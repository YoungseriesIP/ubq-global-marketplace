import { useState } from 'react'
import { X, ShieldCheck, Loader, CheckCircle, AlertCircle, ExternalLink } from 'lucide-react'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { useAuth } from '@/auth/AuthContext'
import { NeedsSignInError, useWalletActions } from '@/auth/payments'
import { api, ApiError } from '@/lib/api'
import { FaucetModal } from './FaucetModal'
import type { Listing } from '../types'

interface PrepareResult {
  contract: string
  alreadyAnchored: boolean
  calls: Array<{ fn: 'registerSeller' | 'anchorListing'; args: string[] }>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function friendly(e: unknown): string {
  if (e instanceof NeedsSignInError) return e.message
  const msg = ((e as { message?: string })?.message ?? '').toLowerCase()
  if (msg.includes('user rejected') || msg.includes('denied') || msg.includes('cancel')) return 'You cancelled. Nothing was recorded.'
  if (msg.includes('insufficient') || msg.includes('exceeds balance') || msg.includes('fee')) return 'Your wallet needs a little USDC to pay the network fee.'
  if (msg.includes('network switch') || msg.includes('could not switch') || msg.includes('connect the wallet')) return (e as Error).message
  if (e instanceof ApiError) return e.message
  return 'The proof could not be recorded. Nothing was charged except possibly a small network fee. Please try again.'
}

interface AnchorModalProps {
  listing: Listing
  onClose: () => void
  onDone: () => void
}

/** Lets a seller record a listing's fingerprint and price in the marketplace contract. */
export function AnchorModal({ listing, onClose, onDone }: AnchorModalProps) {
  const { config } = useAuth()
  const chainId = config?.chainId ?? listing.chainId
  const { callMarketplace, marketplaceAddress } = useWalletActions(chainId)
  const [status, setStatus] = useState<'idle' | 'working' | 'done' | 'error'>('idle')
  const [step, setStep] = useState('')
  const [error, setError] = useState('')
  const [hash, setHash] = useState<string | null>(null)
  const [faucet, setFaucet] = useState(false)

  async function start() {
    setStatus('working'); setError('')
    try {
      setStep('Checking what needs to be recorded...')
      const prep = await api<PrepareResult>(`/chain/listings/${listing.id}/prepare`, { body: {} })
      let last: string | null = null
      const total = prep.calls.length
      for (const [i, call] of prep.calls.entries()) {
        setStep(call.fn === 'registerSeller'
          ? `Step ${i + 1} of ${total}: register your seller badge (one time). Approve it in your wallet.`
          : `Step ${i + 1} of ${total}: record this listing's proof. Approve it in your wallet.`)
        last = call.fn === 'registerSeller'
          ? await callMarketplace({ fn: 'registerSeller', args: [call.args[0]] })
          : await callMarketplace({ fn: 'anchorListing', args: [call.args[0], call.args[1], call.args[2]] })
      }
      setStep('Checking the contract...')
      for (let attempt = 0; attempt < 8; attempt++) {
        const r = await api<{ ok?: boolean; pending?: boolean }>(`/chain/listings/${listing.id}/confirm`, { body: last ? { txHash: last } : {} })
        if (r.ok) { setHash(last); setStatus('done'); onDone(); return }
        await sleep(2500)
      }
      throw new Error('The contract has not confirmed it yet. Try again in a minute.')
    } catch (e) {
      const text = friendly(e)
      setError(text)
      setStatus('error')
    }
  }

  const explorer = hash ? buildTxExplorerUrl(chainId, hash) : null

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="anchor-title">
      <div className="absolute inset-0" style={{ background: 'rgba(17,24,39,0.5)' }} onClick={status === 'working' ? undefined : onClose} />
      <div className="relative w-full max-w-md rounded-t-3xl sm:rounded-3xl p-6 max-h-[90vh] overflow-y-auto" style={{ background: 'var(--surface-strong)', border: '1px solid var(--border)' }}>
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <ShieldCheck size={20} style={{ color: 'var(--accent)' }} />
            <h2 id="anchor-title" className="display font-bold text-xl" style={{ color: 'var(--ink)' }}>Add an onchain proof</h2>
          </div>
          <button onClick={onClose} disabled={status === 'working'} aria-label="Close" className="w-10 h-10 rounded-full flex items-center justify-center disabled:opacity-40" style={{ background: 'var(--surface-muted)' }}>
            <X size={16} />
          </button>
        </div>

        <p className="text-sm font-semibold mb-1 text-pretty" style={{ color: 'var(--ink)' }}>{listing.title}</p>

        {status === 'done' ? (
          <div className="rounded-2xl p-4 flex gap-3 items-start" style={{ background: 'rgba(26,128,71,0.1)' }}>
            <CheckCircle size={20} style={{ color: 'var(--success)' }} className="shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-semibold" style={{ color: 'var(--success)' }}>Proof recorded</p>
              <p className="text-xs mt-1 text-pretty" style={{ color: 'var(--muted)' }}>Anyone can now check that this listing said exactly this, at this price, at this time.</p>
              {explorer && (
                <a href={explorer} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold mt-2" style={{ color: 'var(--accent)' }}>
                  View on the explorer <ExternalLink size={12} />
                </a>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="rounded-2xl p-4 text-sm space-y-2 mb-4" style={{ background: 'var(--surface-muted)', color: 'var(--muted)' }}>
              <p className="font-semibold" style={{ color: 'var(--ink)' }}>Why add a proof?</p>
              <ul className="list-disc pl-5 space-y-1 text-pretty">
                <li>Buyers can check what you promised, even if the site changes.</li>
                <li>Nobody, including us, can quietly edit it afterwards.</li>
                <li>It builds your public seller record, which stays with your wallet.</li>
              </ul>
              <p className="text-xs pt-1 text-pretty">Only a fingerprint of the listing goes onchain, never your photos or contact details. If you change the listing later, add a new proof. Each step costs a small network fee in USDC.</p>
            </div>

            {status === 'working' && (
              <div className="flex items-start gap-3 rounded-2xl p-4 mb-4" style={{ background: 'var(--surface-muted)' }} role="status">
                <Loader size={18} className="animate-spin shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
                <p className="text-sm text-pretty" style={{ color: 'var(--ink)' }}>{step}</p>
              </div>
            )}

            {status === 'error' && (
              <div className="rounded-xl px-4 py-3 mb-4 flex items-start gap-2 text-sm" style={{ background: 'rgba(186,43,76,0.08)', color: 'var(--danger)' }} role="alert">
                <AlertCircle size={16} className="shrink-0 mt-0.5" />
                <div>
                  <p>{error}</p>
                  {error.includes('network fee') && (
                    <button onClick={() => setFaucet(true)} className="mt-2 font-semibold underline">Get free test USDC</button>
                  )}
                </div>
              </div>
            )}

            <button
              onClick={() => void start()}
              disabled={status === 'working' || !marketplaceAddress}
              className="w-full min-h-[48px] rounded-xl font-semibold text-sm disabled:opacity-50 flex items-center justify-center gap-2"
              style={{ background: 'var(--accent)', color: '#fff' }}
            >
              {status === 'working' ? 'Working...' : status === 'error' ? 'Try again' : 'Record the proof'}
            </button>
            {!marketplaceAddress && (
              <p className="text-xs mt-2 text-center" style={{ color: 'var(--muted)' }}>Onchain proofs are not available on this network.</p>
            )}
          </>
        )}
        {status === 'done' && (
          <button onClick={onClose} className="w-full min-h-[48px] mt-4 rounded-xl font-semibold text-sm" style={{ background: 'var(--surface-muted)', color: 'var(--ink)' }}>Done</button>
        )}
      </div>
      {faucet && <FaucetModal chainId={chainId} onClose={() => setFaucet(false)} />}
    </div>
  )
}
