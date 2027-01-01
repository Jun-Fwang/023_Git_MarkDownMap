/** What a failure from GitHub (`src/core/github/types.ts`) means for the user. */
export function githubError(err: unknown): string {
  const code = String(err);
  if (code === 'offline') return '인터넷이나 GitHub에 연결하지 못했습니다.';
  if (code === 'login') return 'GitHub 로그인이 끝났습니다. 다시 로그인해 주세요.';
  if (code === 'access') return '레포에 접근할 수 없습니다. GitHub App이 그 레포에 설치되어 있는지 확인해 주세요.';
  if (code === 'readonly')
    return 'GitHub에 올릴 권한이 없습니다. GitHub App 설정에서 Contents 권한을 Read and write로 바꾸고, 설치 화면에서 새 권한을 승인해 주세요.';
  if (code === 'limit') return 'GitHub 요청이 너무 많아 잠시 쉽니다.';
  return code;
}
