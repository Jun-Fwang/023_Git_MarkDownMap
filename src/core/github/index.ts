import { isDesktop } from '../fs';
import { demoTree } from '../fs/memoryFs';
import { createMemoryGithub } from './memoryGithub';
import { tauriGithub } from './tauriGithub';
import type { Github } from './types';

export const github: Github = isDesktop
  ? tauriGithub
  : createMemoryGithub(demoTree, 'GitHub 노트', '/데모 폴더/GitHub 노트');
