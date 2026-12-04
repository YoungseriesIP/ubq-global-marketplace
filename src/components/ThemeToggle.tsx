import { Moon, Sun } from 'lucide-react'
import { useTheme } from '@/lib/theme'

/** One-tap switch between light and dark. */
export function ThemeToggle() {
  const { theme, toggle } = useTheme()
  const dark = theme === 'dark'
  return (
    <button
      onClick={toggle}
      aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-pressed={dark}
      title={dark ? 'Light mode' : 'Dark mode'}
      className="w-10 h-10 rounded-full border flex items-center justify-center shrink-0 transition-opacity hover:opacity-80"
      style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)', color: 'var(--ink)' }}
    >
      {dark ? <Sun size={17} /> : <Moon size={17} />}
    </button>
  )
}
