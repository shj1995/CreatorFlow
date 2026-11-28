import { useCallback, useEffect, useState } from 'react';
import type { ThemePreference } from '@creatorflow/shared';

export type ThemeMode = ThemePreference;

const STORAGE_THEME = 'creatorflow.theme';

function getSystemDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function applyTheme(mode: ThemeMode) {
  const isDark = mode === 'dark' || (mode === 'system' && getSystemDark());
  const root = document.documentElement;
  if (isDark) {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
}

export function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_THEME) as ThemeMode | null;
      if (saved === 'light' || saved === 'dark' || saved === 'system') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'system';
  });

  const [resolvedDark, setResolvedDark] = useState<boolean>(() =>
    mode === 'dark' || (mode === 'system' && getSystemDark()),
  );

  useEffect(() => {
    applyTheme(mode);
    setResolvedDark(mode === 'dark' || (mode === 'system' && getSystemDark()));

    if (mode !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      applyTheme('system');
      setResolvedDark(mq.matches);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [mode]);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    try {
      localStorage.setItem(STORAGE_THEME, next);
    } catch {
      // ignore
    }
  }, []);

  const toggle = useCallback(() => {
    setMode(resolvedDark ? 'light' : 'dark');
  }, [resolvedDark, setMode]);

  return { mode, resolvedDark, setMode, toggle };
}
