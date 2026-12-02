import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell } from 'lucide-react'
import { api } from '@/lib/api'

interface Item { id: string; kind: string; title: string; body: string; at: number; read: boolean }
interface Feed { unread: number; items: Item[] }

function ago(ms: number): string {
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000))
  if (s < 90) return 'just now'
  const m = Math.round(s / 60)
  if (m < 90) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 36) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}

/** Bell with unread count. Checks for news every minute while the page is open. */
export function NotificationsBell({ onOpenShop }: { onOpenShop: () => void }) {
  const [feed, setFeed] = useState<Feed>({ unread: 0, items: [] })
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement | null>(null)

  const load = useCallback(() => {
    api<Feed>('/notifications').then(setFeed).catch(() => undefined)
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(load, 60_000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    if (!open) return
    function away(e: MouseEvent) {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  function toggle() {
    const next = !open
    setOpen(next)
    if (next) {
      load()
      if (feed.unread > 0) {
        api('/notifications/read', { body: {} })
          .then(() => setFeed((f) => ({ unread: 0, items: f.items.map((i) => ({ ...i, read: true })) })))
          .catch(() => undefined)
      }
    }
  }

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={toggle}
        aria-label={feed.unread > 0 ? `${feed.unread} new notifications` : 'Notifications'}
        className="relative w-9 h-9 rounded-full flex items-center justify-center border"
        style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)', color: 'var(--ink)' }}
      >
        <Bell size={16} />
        {feed.unread > 0 && (
          <span
            className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center"
            style={{ background: 'var(--danger)', color: '#fff' }}
          >
            {feed.unread > 9 ? '9+' : feed.unread}
          </span>
        )}
      </button>
      {open && (
        <div
          className="absolute right-0 mt-2 w-[min(92vw,22rem)] rounded-2xl border shadow-xl z-50 overflow-hidden"
          style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)' }}
        >
          <div className="px-4 py-3 text-sm font-bold" style={{ color: 'var(--ink)', borderBottom: '1px solid var(--border)' }}>
            Notifications
          </div>
          {feed.items.length === 0 ? (
            <p className="px-4 py-6 text-sm text-center" style={{ color: 'var(--muted)' }}>
              Nothing yet. Orders, disputes and reviews will show up here.
            </p>
          ) : (
            <ul className="max-h-[60vh] overflow-y-auto">
              {feed.items.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    onClick={() => { setOpen(false); onOpenShop() }}
                    className="w-full text-left px-4 py-3 block"
                    style={{ background: i.read ? 'transparent' : 'rgba(30,64,175,0.06)', borderBottom: '1px solid var(--border)' }}
                  >
                    <span className="block text-sm font-semibold" style={{ color: 'var(--ink)' }}>{i.title}</span>
                    <span className="block text-xs mt-0.5" style={{ color: 'var(--muted)' }}>{i.body}</span>
                    <span className="block text-[11px] mt-1" style={{ color: 'var(--subtle)' }}>{ago(i.at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
