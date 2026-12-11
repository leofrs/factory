import { useEffect, useState } from 'react';

export type Theme = 'dark' | 'light';

export function useTheme() {
  // O HTML restaura a preferência antes da primeira pintura da página.
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  );

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      window.localStorage.setItem('changestack.theme', theme);
    } catch {
      // A alternância continua disponível quando o storage está bloqueado.
    }
  }, [theme]);

  const toggleTheme = () => setTheme((current) => (current === 'dark' ? 'light' : 'dark'));

  return { theme, toggleTheme };
}
