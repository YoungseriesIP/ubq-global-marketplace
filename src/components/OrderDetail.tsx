import { X, Copy, Printer, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import type { ApiOrder } from '@/lib/api'
import { useCurrency } from '@/lib/currency'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { OrderActions } from './OrderActions'
import { StatusPill } from './ShopPage'

interface Props {
  order: ApiOrder
  chainId: number
  contract: string | null
  explorerBase: string | null
  releaseSeconds: number | null
  disputeSeconds: number | null
  onClose: () => void
  onChanged: () => void
}

const when = (ms: number | null | undefined): string => (ms ? new Date(ms).toLocaleString() : '')
const short = (a?: string | null): string => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '')

interface Step { label: string; at: string; done: boolean }

/** The steps an order goes through, using only times we actually recorded. */
export function timelineOf(o: ApiOrder): Step[] {
  const created = Date.parse(o.createdAt)
  const finished = o.status === 'verified' || o.status === 'refunded'
  const steps: Step[] = [{ label: 'Order started', at: when(created), done: true }]
  if (o.escrow) {
    const funded = o.fundedAt ?? (o.status !== 'escrow_pending' ? created : null)
    steps.push({ label: 'Payment held in escrow', at: when(funded), done: !!funded && o.status !== 'escrow_pending' })
    if (o.disputedAt) steps.push({ label: 'Dispute opened', at: when(o.disputedAt), done: true })
    steps.push({
      label: o.status === 'refunded' ? 'Refunded to the buyer' : 'Delivery confirmed, money released',
      at: when(o.finalAt ?? o.verifiedAt), done: finished,
    })
  } else {
    steps.push({ label: 'Paid directly to the seller', at: when(o.verifiedAt), done: o.status === 'verified' })
  }
  return steps
}

export function receiptText(o: ApiOrder, contract: string | null): string {
  const feeNote = o.escrow ? 'Platform fee: 2% of the amount, taken from the seller when the money is released.' : 'No platform fee on direct payments.'
  return [
    'UBQ Global Marketplace receipt',
    `Item: ${o.title}`,
    `Amount: ${o.amountUsdc} USDC`,
    feeNote,
    `Order: ${o.id}`,
    `Buyer: ${o.buyer ?? ''}`,
    `Seller: ${o.seller ?? ''}`,
    `Status: ${o.status}`,
    o.txHash ? `Payment transaction: ${o.txHash}` : '',
    o.onchainOrderKey ? `Order key onchain: ${o.onchainOrderKey}` : '',
    contract ? `Contract: ${contract}` : '',
  ].filter(Boolean).join('\n')
}

export function OrderDetail({ order: o, chainId, contract, explorerBase, releaseSeconds, disputeSeconds, onClose, onChanged }: Props) {
  const { localText } = useCurrency()
  const steps = timelineOf(o)
  const local = localText(o.amountUsdc)
  const fee = o.escrow ? (Number(o.amountUsdc) * 0.02).toFixed(2) : null
  const net = fee ? (Number(o.amountUsdc) - Number(fee)).toFixed(2) : null
  const row = 'flex justify-between gap-3 text-sm py-1.5'

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label="Order details">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-full sm:max-w-lg max-h-[88vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl p-5 border" style={{ background: 'var(--surface-strong)', borderColor: 'var(--border)' }}>
        <div className="flex items-start justify-between gap-3 mb-3">
          <div>
            <h3 className="display font-bold text-lg" style={{ color: 'var(--ink)' }}>{o.title}</h3>
            <div className="mt-1"><StatusPill status={o.status} /></div>
          </div>
          <button onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full flex items-center justify-center" style={{ background: 'var(--surface-muted)' }}><X size={16} /></button>
        </div>

        <ol className="space-y-3 mb-4">
          {steps.map((s, i) => (
            <li key={i} className="flex items-start gap-3">
              <span className="mt-1 w-3 h-3 rounded-full shrink-0" style={{ background: s.done ? 'var(--success)' : 'var(--border)' }} />
              <span className="text-sm" style={{ color: s.done ? 'var(--ink)' : 'var(--muted)' }}>
                {s.label}
                {s.at && <span className="block text-xs" style={{ color: 'var(--subtle)' }}>{s.at}</span>}
              </span>
            </li>
          ))}
        </ol>

        <div className="rounded-2xl border p-4 mb-4" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <h4 className="text-xs font-bold uppercase tracking-wide mb-1" style={{ color: 'var(--muted)' }}>Receipt</h4>
          <div className={row}><span style={{ color: 'var(--muted)' }}>Amount</span><span className="font-semibold" style={{ color: 'var(--ink)' }}>{o.amountUsdc} USDC{local ? ` (${local})` : ''}</span></div>
          {fee && net && <div className={row}><span style={{ color: 'var(--muted)' }}>Platform fee (2%)</span><span style={{ color: 'var(--ink)' }}>{fee} USDC, seller receives {net}</span></div>}
          <div className={row}><span style={{ color: 'var(--muted)' }}>Buyer</span><span className="font-mono text-xs" style={{ color: 'var(--ink)' }}>{short(o.buyer)}</span></div>
          <div className={row}><span style={{ color: 'var(--muted)' }}>Seller</span><span className="font-mono text-xs" style={{ color: 'var(--ink)' }}>{short(o.seller)}</span></div>
          <div className={row}><span style={{ color: 'var(--muted)' }}>Order</span><span className="font-mono text-xs" style={{ color: 'var(--ink)' }}>{o.id.slice(0, 8)}</span></div>
          {o.txHash && (
            <div className={row}>
              <span style={{ color: 'var(--muted)' }}>Payment proof</span>
              <a href={buildTxExplorerUrl(chainId, o.txHash)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--accent-hover)' }}>
                View on explorer <ExternalLink size={12} />
              </a>
            </div>
          )}
          {o.escrow && contract && explorerBase && (
            <div className={row}>
              <span style={{ color: 'var(--muted)' }}>Contract</span>
              <a href={`${explorerBase}/address/${contract}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--accent-hover)' }}>
                {short(contract)} <ExternalLink size={12} />
              </a>
            </div>
          )}
        </div>

        <div className="flex gap-2 flex-wrap mb-3">
          <button
            onClick={() => { void navigator.clipboard.writeText(receiptText(o, contract)).then(() => toast.success('Receipt copied')) }}
            className="min-h-[40px] px-3 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
            style={{ background: 'var(--surface-muted)', color: 'var(--ink)' }}
          ><Copy size={14} /> Copy receipt</button>
          <button
            onClick={() => window.print()}
            className="min-h-[40px] px-3 rounded-xl text-xs font-bold inline-flex items-center gap-1.5"
            style={{ background: 'var(--surface-muted)', color: 'var(--ink)' }}
          ><Printer size={14} /> Print</button>
        </div>

        <OrderActions order={o} chainId={chainId} releaseSeconds={releaseSeconds} disputeSeconds={disputeSeconds} onChanged={onChanged} />
      </div>
    </div>
  )
}
