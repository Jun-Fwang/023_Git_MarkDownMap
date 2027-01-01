//! GitHub login, receiving (PRD C-24) and sending notes (PRD C-25). Everything that needs the token happens
//! here: the web side only gets file lists, texts and short error codes. The web side
//! decides what to do with each file (`src/core/github/`).
//!
//! Error codes: `offline`, `login` (log in again), `access` (repository not reachable),
//! `limit` (too many requests), `readonly` (sending is not allowed), `moved` (the branch got
//! other commits); anything else is a message.

use base64::Engine;
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode, header};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json as to_json};
use sha1::{Digest, Sha1};
use std::collections::{BTreeMap, HashMap};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_fs::FsExt;
use tokio::sync::Mutex;

/// The public id of the MarkDownMap GitHub App. Not a secret: the device flow needs none.
const CLIENT_ID: &str = "Iv23liOTs6ehHlTIzmyQ";
const NOTE_TYPES: &[&str] = &["md", "markdown"];
/// Larger files stay on this computer (GitHub takes up to 100 MB, as base64).
const MAX_BYTES: u64 = 50 * 1024 * 1024;

type Res<T> = Result<T, String>;

/// The login kept in Windows Credential Manager. Access tokens last 8 hours, refresh
/// tokens 6 months and work once.
#[derive(Clone, Serialize, Deserialize)]
struct Login {
    access: String,
    refresh: Option<String>,
    /// Unix seconds; None: does not expire.
    expires: Option<u64>,
    name: String,
}

pub struct Github {
    client: Client,
    /// The code shown to the user while a login waits.
    device: Mutex<Option<String>>,
    /// Held while the login is read or renewed: a refresh token must be used only once.
    login: Mutex<()>,
    hashes: std::sync::Mutex<Hashes>,
}

/// The git id of each file as last read, good while its time and size stay the same.
type Hashes = HashMap<PathBuf, (SystemTime, u64, String)>;

impl Github {
    pub fn new() -> Self {
        // reqwest is built without a crypto provider of its own (as the updater uses it).
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            #[allow(deprecated)] // the same provider as tauri-plugin-updater
            let ring = rustls::crypto::ring::default_provider();
            let _ = ring.install_default();
        }
        let client = Client::builder()
            .user_agent("MarkDownMap")
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .build()
            .expect("http client");
        Self { client, device: Mutex::new(None), login: Mutex::new(()), hashes: Default::default() }
    }
}

/// Debug builds can talk to a fake server on this computer; the released app cannot.
fn test_setting(_name: &str) -> Option<String> {
    #[cfg(debug_assertions)]
    return std::env::var(_name).ok();
    #[cfg(not(debug_assertions))]
    None
}

fn web(path: &str) -> String {
    test_setting("MARKDOWNMAP_GITHUB").unwrap_or("https://github.com".into()) + path
}

fn api(path: &str) -> String {
    test_setting("MARKDOWNMAP_GITHUB").unwrap_or("https://api.github.com".into()) + path
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

// ----- the stored login -----

fn entry(app: &AppHandle) -> Res<keyring::Entry> {
    keyring::Entry::new(&format!("{}/github", app.config().identifier), "login").map_err(text)
}

fn load(app: &AppHandle) -> Res<Option<Login>> {
    match entry(app)?.get_password() {
        Ok(json) => Ok(serde_json::from_str(&json).ok()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(text(e)),
    }
}

fn store(app: &AppHandle, login: &Login) -> Res<()> {
    entry(app)?.set_password(&serde_json::to_string(login).map_err(text)?).map_err(text)
}

// ----- requests -----

#[derive(Deserialize)]
struct TokenReply {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
    error: Option<String>,
}

impl TokenReply {
    fn login(self, name: String) -> Res<Login> {
        Ok(Login {
            access: self.access_token.ok_or("login")?,
            refresh: self.refresh_token,
            expires: self.expires_in.map(|s| now() + s),
            name,
        })
    }
}

async fn send(request: RequestBuilder) -> Res<Response> {
    request.send().await.map_err(|_| "offline".to_string())
}

async fn json<T: DeserializeOwned>(response: Response) -> Res<T> {
    response.json().await.map_err(|e| if e.is_decode() { text(e) } else { "offline".into() })
}

async fn ask_token(gh: &Github, form: &[(&str, &str)]) -> Res<TokenReply> {
    let request = gh.client.post(web("/login/oauth/access_token")).header(header::ACCEPT, "application/json");
    let reply = send(request.form(form)).await?;
    if reply.status().is_server_error() {
        return Err("offline".into());
    }
    json(reply).await
}

/// A token that works now. `rejected` is one GitHub just refused, to be renewed even if
/// it should still be valid.
async fn token(app: &AppHandle, gh: &Github, rejected: Option<&str>) -> Res<String> {
    let _one = gh.login.lock().await;
    let login = load(app)?.ok_or("login")?;
    let fresh = login.expires.is_none_or(|t| t > now() + 120);
    if fresh && rejected != Some(login.access.as_str()) {
        return Ok(login.access);
    }
    let refresh = login.refresh.as_deref().ok_or("login")?;
    let form = [("client_id", CLIENT_ID), ("grant_type", "refresh_token"), ("refresh_token", refresh)];
    let reply = ask_token(gh, &form).await?;
    if reply.access_token.is_none() {
        // Another window of the app may have used the refresh token first.
        let other = load(app)?.ok_or("login")?;
        return if other.access != login.access { Ok(other.access) } else { Err("login".into()) };
    }
    let next = reply.login(login.name)?;
    store(app, &next)?;
    Ok(next.access)
}

/// GET from the API; None when it is still what `etag` names.
async fn get(app: &AppHandle, gh: &Github, path: &str, accept: &str, etag: Option<&str>) -> Res<Option<Response>> {
    let request = || {
        let request = gh.client.get(api(path)).header(header::ACCEPT, accept);
        match etag {
            Some(etag) => request.header(header::IF_NONE_MATCH, etag),
            None => request,
        }
    };
    call(app, gh, false, request).await
}

/// Creates or moves something in the repository.
async fn write_json<T: DeserializeOwned>(app: &AppHandle, gh: &Github, method: Method, path: &str, body: Value) -> Res<T> {
    let request = || {
        let request = gh.client.request(method.clone(), api(path)).header(header::ACCEPT, "application/vnd.github+json");
        request.timeout(Duration::from_secs(300)).json(&body)
    };
    json(call(app, gh, true, request).await?.ok_or("offline")?).await
}

/// One request with a login that works; None: not modified.
async fn call(app: &AppHandle, gh: &Github, writes: bool, request: impl Fn() -> RequestBuilder) -> Res<Option<Response>> {
    let mut rejected: Option<String> = None;
    loop {
        let token = token(app, gh, rejected.as_deref()).await?;
        let response = send(request().bearer_auth(&token).header("X-GitHub-Api-Version", "2022-11-28")).await?;
        let status = response.status();
        if status == StatusCode::NOT_MODIFIED {
            return Ok(None);
        }
        if status.is_success() {
            return Ok(Some(response));
        }
        let limited = status == StatusCode::TOO_MANY_REQUESTS
            || response.headers().get("x-ratelimit-remaining").is_some_and(|v| v == "0")
            || response.headers().contains_key(header::RETRY_AFTER);
        let reply: Value = response.json().await.unwrap_or_default();
        let said = reply["message"].as_str().unwrap_or_default();
        let limited = limited || said.contains("rate limit");
        return match status {
            StatusCode::UNAUTHORIZED if rejected.is_none() => {
                rejected = Some(token);
                continue;
            }
            StatusCode::UNAUTHORIZED => Err("login".into()),
            StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS if limited => Err("limit".into()),
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND if writes => Err("readonly".into()),
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => Err("access".into()),
            StatusCode::UNPROCESSABLE_ENTITY if said.contains("fast forward") => Err("moved".into()),
            s if s.is_server_error() => Err("offline".into()),
            s => Err(format!("GitHub {s} {said}").trim_end().into()),
        };
    }
}

async fn get_json<T: DeserializeOwned>(app: &AppHandle, gh: &Github, path: &str) -> Res<T> {
    json(get(app, gh, path, "application/vnd.github+json", None).await?.ok_or("offline")?).await
}

async fn blob(app: &AppHandle, gh: &Github, repo: &str, sha: &str) -> Res<Vec<u8>> {
    check_repo(repo)?;
    check_sha(sha)?;
    let path = format!("/repos/{repo}/git/blobs/{sha}");
    let reply = get(app, gh, &path, "application/vnd.github.raw+json", None).await?.ok_or("offline")?;
    let bytes = reply.bytes().await.map_err(|_| "offline")?.to_vec();
    if git_sha(&bytes) != sha {
        return Err("offline".into()); // cut off on the way
    }
    Ok(bytes)
}

fn check_sha(sha: &str) -> Res<()> {
    let ok = sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit());
    if ok { Ok(()) } else { Err("not a git id".into()) }
}

fn check_repo(repo: &str) -> Res<()> {
    let part = |s: &str| {
        !s.is_empty() && is_safe_name(s) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    };
    let ok = repo.split_once('/').is_some_and(|(owner, name)| part(owner) && part(name));
    if ok { Ok(()) } else { Err(format!("not a repository: {repo}")) }
}

// ----- files -----

fn git_sha(bytes: &[u8]) -> String {
    let mut hash = Sha1::new();
    hash.update(format!("blob {}\0", bytes.len()));
    hash.update(bytes);
    hash.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// A name Windows can hold, that does not lead out of its folder.
fn is_safe_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let numbered = |p: &str| stem.strip_prefix(p).is_some_and(|n| n.chars().count() == 1 && n != "0");
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT");
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains(|c: char| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !device
}

/// Notes and pictures are received; hidden files (`.github`, `.obsidian`) are not.
fn is_note(path: &str) -> bool {
    let p = Path::new(path);
    let note = p
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| NOTE_TYPES.contains(&e.to_ascii_lowercase().as_str()));
    (note || crate::is_image(p)) && !path.split('/').any(|part| part.starts_with('.'))
}

fn notes_folder(app: &AppHandle, repo: &str) -> Res<PathBuf> {
    check_repo(repo)?;
    let base = match test_setting("MARKDOWNMAP_NOTES") {
        Some(dir) => PathBuf::from(dir),
        None => app.path().home_dir().map_err(text)?.join("MarkDownMap"),
    };
    Ok(base.join(repo.split('/').nth(1).unwrap_or_default()))
}

fn local_path(root: &Path, path: &str) -> Res<PathBuf> {
    if !is_note(path) || !path.split('/').all(is_safe_name) {
        return Err(format!("not a note: {path}"));
    }
    Ok(path.split('/').fold(root.to_path_buf(), |dir, name| dir.join(name)))
}

fn sha_on_disk(file: &Path) -> Res<Option<String>> {
    match std::fs::read(file) {
        Ok(bytes) => Ok(Some(git_sha(&bytes))),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(text(e)),
    }
}

/// Puts a file in place at once (never half written), only while the one there is still
/// `expected` (None: no file). False when it is not.
fn replace(file: &Path, bytes: &[u8], expected: Option<&str>) -> Res<bool> {
    let dir = file.parent().ok_or("no folder")?;
    std::fs::create_dir_all(dir).map_err(text)?;
    let temp = dir.join(format!(".markdownmap-{}.tmp", git_sha(file.to_string_lossy().as_bytes())));
    std::fs::write(&temp, bytes).map_err(text)?;
    let done = match sha_on_disk(file) {
        Ok(sha) if sha.as_deref() == expected => std::fs::rename(&temp, file).map(|_| true).map_err(text),
        Ok(_) => Ok(false),
        Err(e) => Err(e),
    };
    if !matches!(done, Ok(true)) {
        let _ = std::fs::remove_file(&temp);
    }
    done
}

fn hashes(dir: &Path, prefix: &str, known: &mut Hashes, found: &mut BTreeMap<String, String>) -> Res<()> {
    for item in std::fs::read_dir(dir).map_err(text)? {
        let item = item.map_err(text)?;
        let Ok(name) = item.file_name().into_string() else { continue };
        let path = format!("{prefix}{name}");
        let kind = item.file_type().map_err(text)?;
        if kind.is_dir() && !name.starts_with('.') {
            hashes(&item.path(), &format!("{path}/"), known, found)?;
        } else if kind.is_file() && is_note(&path) {
            // Taken before reading: a change while it is read shows next time.
            let Ok(meta) = std::fs::metadata(item.path()) else { continue };
            let time = meta.modified().map_err(text)?;
            let sha = match known.get(&item.path()) {
                Some((t, size, sha)) if (*t, *size) == (time, meta.len()) => Some(sha.clone()),
                _ => sha_on_disk(&item.path())?,
            };
            if let Some(sha) = sha {
                known.insert(item.path(), (time, meta.len(), sha.clone()));
                found.insert(path, sha);
            }
        }
    }
    Ok(())
}

// ----- commands: login -----

#[derive(Deserialize)]
struct DeviceReply {
    device_code: String,
    user_code: String,
    verification_uri: String,
    interval: u64,
}

#[derive(Serialize)]
pub struct LoginCode {
    code: String,
    url: String,
    interval: u64,
}

/// Starts a login: the code to type on GitHub's page.
#[tauri::command]
pub async fn gh_login_start(gh: State<'_, Github>) -> Res<LoginCode> {
    let request = gh.client.post(web("/login/device/code")).header(header::ACCEPT, "application/json");
    let reply: DeviceReply = json(send(request.form(&[("client_id", CLIENT_ID)])).await?).await?;
    *gh.device.lock().await = Some(reply.device_code);
    Ok(LoginCode { code: reply.user_code, url: reply.verification_uri, interval: reply.interval })
}

/// Whether the code was entered yet: `done`, `wait`, `slower`, `expired` or `denied`.
#[tauri::command]
pub async fn gh_login_poll(app: AppHandle, gh: State<'_, Github>) -> Res<String> {
    let mut device = gh.device.lock().await;
    let code = device.clone().ok_or("expired")?;
    let form = [
        ("client_id", CLIENT_ID),
        ("device_code", code.as_str()),
        ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
    ];
    let reply = ask_token(&gh, &form).await?;
    let state = match reply.error.as_deref() {
        None => "done",
        Some("authorization_pending") => "wait",
        Some("slow_down") => "slower",
        Some("expired_token") => "expired",
        Some("access_denied") => "denied",
        Some(other) => return Err(format!("GitHub: {other}")),
    };
    if state == "done" {
        *device = None;
        #[derive(Deserialize)]
        struct User {
            login: String,
        }
        {
            let _one = gh.login.lock().await;
            store(&app, &reply.login(String::new())?)?;
        }
        // The name is only shown; the login holds without it.
        if let Ok(user) = get_json::<User>(&app, &gh, "/user").await {
            let _one = gh.login.lock().await;
            // Read again: asking for the name may have renewed the token.
            if let Some(login) = load(&app)? {
                store(&app, &Login { name: user.login, ..login })?;
            }
        }
    }
    Ok(state.into())
}

/// The account logged in on this computer, or None.
#[tauri::command(async)]
pub fn gh_account(app: AppHandle) -> Res<Option<String>> {
    Ok(load(&app)?.map(|l| l.name))
}

#[tauri::command]
pub async fn gh_logout(app: AppHandle, gh: State<'_, Github>) -> Res<()> {
    let _one = gh.login.lock().await;
    match entry(&app)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(text(e)),
    }
}

// ----- commands: repository -----

#[derive(Serialize, Deserialize)]
pub struct Repo {
    full_name: String,
    private: bool,
}

/// The repositories the GitHub App was installed on.
#[tauri::command]
pub async fn gh_repos(app: AppHandle, gh: State<'_, Github>) -> Res<Vec<Repo>> {
    #[derive(Deserialize)]
    struct Installation {
        id: u64,
    }
    #[derive(Deserialize)]
    struct Installations {
        installations: Vec<Installation>,
    }
    #[derive(Deserialize)]
    struct Repos {
        repositories: Vec<Repo>,
    }
    let all: Installations = get_json(&app, &gh, "/user/installations?per_page=100").await?;
    let mut repos = Vec::new();
    for i in all.installations {
        let path = format!("/user/installations/{}/repositories?per_page=100", i.id);
        repos.extend(get_json::<Repos>(&app, &gh, &path).await?.repositories);
    }
    Ok(repos)
}

#[derive(Serialize)]
pub struct Folder {
    path: String,
    /// It was not there: nothing in it was deleted by the user.
    created: bool,
}

/// The app's own folder for a repository's notes, made when missing and readable from now on.
#[tauri::command(async)]
pub fn gh_folder(app: AppHandle, repo: String) -> Res<Folder> {
    let dir = notes_folder(&app, &repo)?;
    let created = !dir.is_dir();
    std::fs::create_dir_all(&dir).map_err(text)?;
    app.fs_scope().allow_directory(&dir, true).map_err(text)?;
    Ok(Folder { path: dir.to_string_lossy().into_owned(), created })
}

#[derive(Serialize)]
pub struct Head {
    commit: String,
    etag: Option<String>,
}

/// The newest commit, or None while it is the one `etag` came with (costs no quota).
#[tauri::command]
pub async fn gh_head(app: AppHandle, gh: State<'_, Github>, repo: String, etag: Option<String>) -> Res<Option<Head>> {
    check_repo(&repo)?;
    let path = format!("/repos/{repo}/commits/HEAD");
    let Some(reply) = get(&app, &gh, &path, "application/vnd.github.sha", etag.as_deref()).await? else {
        return Ok(None);
    };
    let etag = reply.headers().get(header::ETAG).and_then(|v| v.to_str().ok()).map(String::from);
    let commit = reply.text().await.map_err(|_| "offline")?.trim().to_string();
    check_sha(&commit)?;
    Ok(Some(Head { commit, etag }))
}

#[derive(Serialize)]
pub struct Tree {
    files: BTreeMap<String, String>,
    /// Notes whose names Windows cannot hold.
    skipped: Vec<String>,
}

/// The notes of a commit: path → git id.
#[tauri::command]
pub async fn gh_tree(app: AppHandle, gh: State<'_, Github>, repo: String, commit: String) -> Res<Tree> {
    #[derive(Deserialize)]
    struct Item {
        path: String,
        mode: String,
        sha: String,
    }
    #[derive(Deserialize)]
    struct Reply {
        tree: Vec<Item>,
        truncated: bool,
    }
    check_repo(&repo)?;
    check_sha(&commit)?;
    let reply: Reply = get_json(&app, &gh, &format!("/repos/{repo}/git/trees/{commit}?recursive=1")).await?;
    if reply.truncated {
        return Err("레포에 파일이 너무 많아 목록을 다 받지 못했습니다".into());
    }
    let mut tree = Tree { files: BTreeMap::new(), skipped: Vec::new() };
    // Ordinary files only: no folders, links or submodules.
    for item in reply.tree.into_iter().filter(|i| i.mode.starts_with("100") && is_note(&i.path)) {
        if item.path.split('/').all(is_safe_name) {
            tree.files.insert(item.path, item.sha);
        } else {
            tree.skipped.push(item.path);
        }
    }
    Ok(tree)
}

/// A file's content as it is in the repository.
#[tauri::command]
pub async fn gh_blob(app: AppHandle, gh: State<'_, Github>, repo: String, sha: String) -> Res<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(blob(&app, &gh, &repo, &sha).await?))
}

// ----- commands: the notes folder -----

/// The notes on this computer: path → git id.
#[tauri::command(async)]
pub fn notes_list(app: AppHandle, gh: State<'_, Github>, repo: String) -> Res<BTreeMap<String, String>> {
    let mut found = BTreeMap::new();
    let mut known = gh.hashes.lock().unwrap_or_else(|e| e.into_inner());
    hashes(&notes_folder(&app, &repo)?, "", &mut known, &mut found)?;
    Ok(found)
}

/// Downloads a file into place; false when the one there is not `expected` any more.
#[tauri::command]
pub async fn notes_receive(
    app: AppHandle,
    gh: State<'_, Github>,
    repo: String,
    path: String,
    sha: String,
    expected: Option<String>,
) -> Res<bool> {
    let file = local_path(&notes_folder(&app, &repo)?, &path)?;
    let bytes = blob(&app, &gh, &repo, &sha).await?;
    replace(&file, &bytes, expected.as_deref())
}

/// Writes a merged text; false when the file there is not `expected` any more.
#[tauri::command(async)]
pub fn notes_write(app: AppHandle, repo: String, path: String, content: String, expected: String) -> Res<bool> {
    let file = local_path(&notes_folder(&app, &repo)?, &path)?;
    replace(&file, content.as_bytes(), Some(&expected))
}

/// Moves a file to the Recycle Bin; false when it is not `expected` any more.
#[tauri::command(async)]
pub fn notes_trash(app: AppHandle, repo: String, path: String, expected: String) -> Res<bool> {
    let file = local_path(&notes_folder(&app, &repo)?, &path)?;
    if sha_on_disk(&file)?.as_deref() != Some(&expected) {
        return Ok(false);
    }
    trash::delete(&file).map_err(text)?;
    Ok(true)
}

// ----- commands: sending (PRD C-25) -----

#[derive(Deserialize)]
pub struct Change {
    path: String,
    /// The git id it has here; None: deleted.
    id: Option<String>,
}

#[derive(Serialize)]
pub struct Sent {
    /// The new commit (`parent` when nothing could be sent). None: GitHub got another commit
    /// or a file here changed meanwhile, and nothing was sent.
    commit: Option<String>,
    too_big: Vec<String>,
}

/// Text that can go into a tree request as it is; anything else is uploaded as bytes.
fn inline(path: &str, bytes: Vec<u8>) -> Result<String, Vec<u8>> {
    if crate::is_image(Path::new(path)) || bytes.starts_with(b"\xEF\xBB\xBF") || bytes.contains(&0) {
        return Err(bytes);
    }
    String::from_utf8(bytes).map_err(|e| e.into_bytes())
}

/// Puts changes of the notes folder on the default branch as one commit on top of `parent`.
/// The branch only ever moves forward, so a commit made elsewhere is never lost.
#[tauri::command]
pub async fn notes_send(
    app: AppHandle,
    gh: State<'_, Github>,
    repo: String,
    parent: String,
    changes: Vec<Change>,
    message: String,
) -> Res<Sent> {
    #[derive(Deserialize)]
    struct Id {
        sha: String,
    }
    #[derive(Deserialize)]
    struct Commit {
        tree: Id,
    }
    #[derive(Deserialize)]
    struct Info {
        default_branch: String,
    }
    let root = notes_folder(&app, &repo)?;
    check_sha(&parent)?;
    let mut items = Vec::new();
    let mut too_big = Vec::new();
    for Change { path, id } in changes {
        let file = local_path(&root, &path)?;
        let mut item = to_json!({ "path": &path, "mode": "100644", "type": "blob" });
        let Some(id) = id else {
            item["sha"] = Value::Null;
            items.push(item);
            continue;
        };
        if std::fs::metadata(&file).is_ok_and(|m| m.len() > MAX_BYTES) {
            too_big.push(path);
            continue;
        }
        let bytes = match std::fs::read(&file) {
            Ok(bytes) if git_sha(&bytes) == id => bytes,
            Ok(_) => {
                // Read again next time, even if its time and size say it is the same.
                gh.hashes.lock().unwrap_or_else(|e| e.into_inner()).remove(&file);
                return Ok(Sent { commit: None, too_big });
            }
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Sent { commit: None, too_big }),
            Err(e) => return Err(text(e)),
        };
        match inline(&path, bytes) {
            Ok(content) => item["content"] = content.into(),
            Err(bytes) => {
                let content = base64::engine::general_purpose::STANDARD.encode(&bytes);
                let body = to_json!({ "content": content, "encoding": "base64" });
                let made: Id = write_json(&app, &gh, Method::POST, &format!("/repos/{repo}/git/blobs"), body).await?;
                if made.sha != id {
                    return Err("offline".into()); // cut off on the way
                }
                item["sha"] = id.into();
            }
        }
        items.push(item);
    }
    if items.is_empty() {
        return Ok(Sent { commit: Some(parent), too_big });
    }
    let info: Info = get_json(&app, &gh, &format!("/repos/{repo}")).await?;
    let before: Commit = get_json(&app, &gh, &format!("/repos/{repo}/git/commits/{parent}")).await?;
    let body = to_json!({ "base_tree": before.tree.sha, "tree": items });
    let tree: Id = write_json(&app, &gh, Method::POST, &format!("/repos/{repo}/git/trees"), body).await?;
    let body = to_json!({ "message": message, "tree": tree.sha, "parents": [parent] });
    let commit: Id = write_json(&app, &gh, Method::POST, &format!("/repos/{repo}/git/commits"), body).await?;
    check_sha(&commit.sha)?;
    let branch = format!("/repos/{repo}/git/refs/heads/{}", info.default_branch);
    let body = to_json!({ "sha": commit.sha, "force": false });
    match write_json::<Value>(&app, &gh, Method::PATCH, &branch, body).await {
        Ok(_) => Ok(Sent { commit: Some(commit.sha), too_big }),
        Err(e) if e == "moved" => Ok(Sent { commit: None, too_big }),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_ids_match_git() {
        assert_eq!(git_sha(b""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        assert_eq!(git_sha(b"hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
    }

    #[test]
    fn only_plain_text_goes_inline() {
        assert_eq!(inline("a.md", "가\r\n".into()).unwrap(), "가\r\n");
        for bytes in [&b"\xEF\xBB\xBFa"[..], b"a\0b", b"\xB0\xA1"] {
            assert_eq!(inline("a.md", bytes.to_vec()).unwrap_err(), bytes);
        }
        assert!(inline("a.svg", b"<svg/>".to_vec()).is_err());
    }

    #[test]
    fn only_notes_inside_the_folder() {
        let root = Path::new("root");
        for good in ["a.md", "폴더/메모 1.md", "images/p.PNG", "com10.md", "a..b.md"] {
            assert!(local_path(root, good).is_ok(), "{good}");
        }
        for bad in [
            "../a.md", "a/../b.md", "/a.md", "C:/a.md", "a\\b.md", "a:b.md", "con.md", "x/LPT1.md", "nul .md",
            "a./b.md", "a /b.md", "a//b.md", ".git/a.md", ".a.md", "a.exe", "a.bat", "", "a\n.md",
        ] {
            assert!(local_path(root, bad).is_err(), "{bad}");
        }
        for bad in ["a", "a/b/c", "../x", "a/..", "a/b?c", "a/b#", "/b", "a/"] {
            assert!(check_repo(bad).is_err(), "{bad}");
        }
        assert!(check_repo("Some-One/024_Notes.x").is_ok());
    }

    #[test]
    fn files_are_replaced_only_when_as_expected() {
        let root = std::env::temp_dir().join(format!("markdownmap-github-{}", std::process::id()));
        let file = local_path(&root, "폴더/a.md").unwrap();
        assert!(replace(&file, b"1", None).unwrap());
        assert!(!replace(&file, b"2", None).unwrap());
        assert!(!replace(&file, b"2", Some(&git_sha(b"other"))).unwrap());
        assert_eq!(std::fs::read(&file).unwrap(), b"1");
        assert!(replace(&file, b"2", Some(&git_sha(b"1"))).unwrap());
        let mut found = BTreeMap::new();
        let mut known = Hashes::new();
        hashes(&root, "", &mut known, &mut found).unwrap();
        assert_eq!(found, BTreeMap::from([("폴더/a.md".to_string(), git_sha(b"2"))]));
        std::fs::write(&file, b"three").unwrap();
        hashes(&root, "", &mut known, &mut found).unwrap();
        assert_eq!(found["폴더/a.md"], git_sha(b"three"));
        assert_eq!(std::fs::read_dir(file.parent().unwrap()).unwrap().count(), 1); // no temp file left
        std::fs::remove_dir_all(&root).unwrap();
    }
}
