import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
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
  /** The full-page sheet as an image, made ahead so the share sheet opens on the tap itself. */
  const [sheet, setSheet] = useState<File | null>(null);
  const [linkNote, setLinkNote] = useState<string | null>(null);
  const pool = groups.find((entry) => entry.id === poolId);

  useEffect(() => {
    if (!poolId) return;
    let cancelled = false;
    setSvg(null);
    setSheet(null);
    setError(null);
    void (async () => {
      try {
        const url = groupLink(await ensureGroupCode(poolId));
        const markup = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        if (!cancelled) {
          setLink(url);
          setSvg(markup);
        }
        const file = await sheetImage(url).catch(() => null);
        if (!cancelled) setSheet(file);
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
          <div className="qrprint">
            <div className="qrprint__title">{SHEET_TITLE}</div>
            <div className="qrprint__sub">{SHEET_SUB}</div>
            <div className="qrprint__code" dangerouslySetInnerHTML={{ __html: svg }} />
            <ol className="qrprint__steps">
              <li>Scan with your phone's camera</li>
              <li>Sign in with your first and last name</li>
              <li>Add the app to your Home Screen</li>
            </ol>
          </div>
          {/* What prints from a computer: one page, outside the app so nothing else takes up room. */}
          {createPortal(
            <div className="qrprint-page">
              <div className="qrprint__title">{SHEET_TITLE}</div>
              <div className="qrprint__sub">{SHEET_SUB}</div>
              <div className="qrprint__code" dangerouslySetInnerHTML={{ __html: svg }} />
              <ol className="qrprint__steps">
                {STEPS.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </div>,
            document.body,
          )}
          <button type="button" className="btn btn--primary btn--block" disabled={!sheet} onClick={() => sheet && printSheet(sheet)}>
            {sheet ? 'Print or save' : 'Getting it ready…'}
          </button>
          <p className="tiny muted" style={{ margin: 0 }}>
            Opens the share sheet. Pick <strong>Print</strong>, or <strong>Save Image</strong> to print it later.
            The sheet does not say which group it is.
          </p>
          {link ? (
            <>
              <button type="button" className="btn btn--block" onClick={() => void shareLink(link).then(setLinkNote)}>
                Text the link
              </button>
              <p className="tiny muted" style={{ margin: 0 }}>
                {linkNote ?? 'Does the same as the QR code: whoever opens it and signs in is added to the group.'}
              </p>
            </>
          ) : null}
          {link ? <div className="tiny faint" style={{ wordBreak: 'break-all' }}>{link}</div> : null}
        </>
      ) : !error ? (
        <span className="tiny faint">Making the code…</span>
      ) : null}
    </div>
  );
}

const SHEET_TITLE = "Jaren's Fantasy Contests";
const SHEET_SUB = 'Scan to join';
const STEPS = ["Scan with your phone's camera", 'Sign in with your first and last name', 'Add the app to your Home Screen'];

/**
 * A Home Screen app on an iPhone ignores window.print(), so the sheet goes out
 * as a letter-size image through the share sheet, which has Print and Save Image.
 */
export async function sheetImage(url: string): Promise<File> {
  const width = 1700;
  const height = 2200;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  const font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0d1526';
  ctx.font = `900 110px ${font}`;
  ctx.fillText(SHEET_TITLE, width / 2, 300);
  ctx.fillStyle = '#4a5367';
  ctx.font = `500 64px ${font}`;
  ctx.fillText(SHEET_SUB, width / 2, 410);

  const qr = document.createElement('canvas');
  await QRCode.toCanvas(qr, url, { width: 1100, margin: 1, errorCorrectionLevel: 'M' });
  ctx.drawImage(qr, (width - 1100) / 2, 520, 1100, 1100);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#0d1526';
  ctx.font = `500 54px ${font}`;
  const left = 360;
  STEPS.forEach((step, index) => ctx.fillText(`${index + 1}.  ${step}`, left, 1790 + index * 90));

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not make the image');
  return new File([blob], 'scan-to-join.png', { type: 'image/png' });
}

function printSheet(file: File): void {
  const data = { files: [file] };
  if (typeof navigator.canShare === 'function' && navigator.canShare(data)) {
    void navigator.share(data).catch(() => undefined);
    return;
  }
  // No share sheet (a computer): print the page, which prints only the sheet.
  window.print();
}

/** Send the join link on its own, for texting instead of printing. */
async function shareLink(link: string): Promise<string | null> {
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ text: `Join me on Jaren's Fantasy Contests: ${link}` });
      return null;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return null;
    }
  }
  try {
    await navigator.clipboard.writeText(link);
    return 'Link copied. Paste it into a text.';
  } catch {
    return `Copy this link: ${link}`;
  }
}
