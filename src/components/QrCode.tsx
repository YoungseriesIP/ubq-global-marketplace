import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

/** A scannable code. Always dark on white, in every theme, so phone cameras can read it. */
export function QrCode({ value, size = 200, label }: { value: string; size?: number; label: string }) {
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    QRCode.toDataURL(value, { margin: 2, width: size * 2, errorCorrectionLevel: 'M', color: { dark: '#122d45', light: '#ffffff' } })
      .then((url) => { if (live) setSrc(url) })
      .catch(() => { if (live) setSrc(null) })
    return () => { live = false }
  }, [value, size])

  return (
    <div className="rounded-2xl p-2 inline-block" style={{ background: '#ffffff', width: size + 16, height: size + 16 }}>
      {src ? <img src={src} alt={label} width={size} height={size} style={{ filter: 'none' }} /> : <div style={{ width: size, height: size }} aria-busy="true" />}
    </div>
  )
}
