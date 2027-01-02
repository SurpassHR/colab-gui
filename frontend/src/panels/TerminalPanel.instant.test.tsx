import { afterEach, describe, expect, it } from 'vitest';
import { readCachedInstantPrompt } from './TerminalPanel';

describe('readCachedInstantPrompt', () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it('defaults zsh fallback to Oh My Zsh robbyrussell prompt matching Colab', () => {
    const prompt = readCachedInstantPrompt('acc-1', 'test', 'zsh');
    expect(prompt).toContain('➜');
    expect(prompt).toContain('/content');
    expect(prompt).not.toContain('root@');
    expect(prompt).not.toContain('[instant]');
  });

  it('uses bash prompt fallback when shell is bash', () => {
    const prompt = readCachedInstantPrompt('acc-1', 'test', 'bash');
    expect(prompt).toBe('root@test:/content# ');
  });

  it('prefers exact captured session ANSI prompt over shell fallback', () => {
    window.localStorage.setItem('colab-gui:last-prompt:shell:zsh', '\x1b[1;32m➜\x1b[0m  shell-default ');
    window.localStorage.setItem('colab-gui:last-prompt:acc-1::test', '\x1b[1;32m➜\x1b[0m  \x1b[36m/content/work\x1b[0m ');
    expect(readCachedInstantPrompt('acc-1', 'test', 'zsh')).toBe(
      '\x1b[1;32m➜\x1b[0m  \x1b[36m/content/work\x1b[0m ',
    );
    expect(readCachedInstantPrompt('acc-2', 'other', 'zsh')).toBe(
      '\x1b[1;32m➜\x1b[0m  shell-default ',
    );
  });
});
