import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ensureGroupCode, groupLink } from '../lib/groupJoin';
import type { Pool } from '../lib/people';

/**
 * A printable QR code that adds whoever scans it (and signs in) to a group.
 * Made for the office sheet for Arctic; any top-level group can have one.
 */
export function GroupQr({ pools }: { pools: Pool[] }) {
  const groups = pools.filter((pool) => !pool.parent);
  const [poolId, setPoolId] = useState<string>(() => (groups.some((p) => p.id === 'arctic') ? 'arctic' : groups[0]?.id ?? ''));
  const [link, setLink] = useState<string | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pool = groups.find((entry) => entry.id === poolId);

  useEffect(() => {
    if (!poolId) return;
    let cancelled = false;
    setSvg(null);
    setError(null);
    void (async () => {
      try {
        const url = groupLink(await ensureGroupCode(poolId));
        const markup = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        if (!cancelled) {
          setLink(url);
          setSvg(markup);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Could not make the QR code.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [poolId]);

  if (groups.length === 0) return null;

  return (
    <div className="card stack">
      <div className="label" style={{ margin: 0 }}>
        QR code to join a group
      </div>
      <p className="tiny muted" style={{ margin: 0 }}>
        Print it and put it up. Whoever scans it and signs in is added to the group and gets its open invites.
      </p>
      {groups.length > 1 ? (
        <select className="select" value={poolId} onChange={(event) => setPoolId(event.target.value)} aria-label="Group">
          {groups.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
      ) : null}
      {error ? <p className="tiny" style={{ color: 'var(--bad)', margin: 0 }}>{error}</p> : null}
      {svg && pool ? (
        <>
          {/* This block is all that prints. */}
          <div className="qrprint">
            <div className="qrprint__title">Join {pool.name}</div>
            <div className="qrprint__sub">on Jaren's Fantasy Contests</div>
            <div className="qrprint__code" dangerouslySetInnerHTML={{ __html: svg }} />
            <ol className="qrprint__steps">
              <li>Scan with your phone's camera</li>
              <li>Sign in with your first and last name</li>
              <li>Add the app to your Home Screen</li>
            </ol>
          </div>
          <button type="button" className="btn btn--primary btn--block" onClick={() => window.print()}>
            Print
          </button>
          {link ? <div className="tiny faint" style={{ wordBreak: 'break-all' }}>{link}</div> : null}
        </>
      ) : !error ? (
        <span className="tiny faint">Making the code…</span>
      ) : null}
    </div>
  );
}
