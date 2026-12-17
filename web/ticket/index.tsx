// Adapted from the supplied TicketCard and TiltCard. Keep the profile in the
// server HTML so it also works in previews without JS or WebGL.
import { useLayoutEffect, useRef, useSyncExternalStore, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Dithering } from './dithering';

const motion = matchMedia('(prefers-reduced-motion: reduce)');
function subscribe(onChange: () => void) {
  motion.addEventListener('change', onChange);
  return () => motion.removeEventListener('change', onChange);
}

function TiltCard({children, maxTilt = 9, scale = 1.02, glare = 0.16}: {
  children: ReactNode; maxTilt?: number; scale?: number; glare?: number;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const reduced = useSyncExternalStore(subscribe, () => motion.matches);
  function onLeave() {
    const el = cardRef.current;
    if (!el) return;
    el.removeAttribute('data-hover');
    el.style.transform = 'perspective(1200px) rotateX(0deg) rotateY(0deg) scale(1)';
    el.style.removeProperty('--glare');
  }
  useLayoutEffect(onLeave, [reduced]);
  function onMove(e: PointerEvent<HTMLDivElement>) {
    const el = cardRef.current;
    if (!el || reduced || !e.isPrimary) return;
    const rect = el.getBoundingClientRect();
    const dx = (e.clientX - rect.left) / rect.width - 0.5;
    const dy = (e.clientY - rect.top) / rect.height - 0.5;
    el.dataset.hover = '';
    el.style.transform = `perspective(1200px) rotateX(${-dy*2*maxTilt}deg) rotateY(${dx*2*maxTilt}deg) scale(${scale})`;
    el.style.setProperty('--glare', `radial-gradient(38% 55% at ${(dx+.5)*100}% ${(dy+.5)*100}%, rgba(255,255,255,${glare}), transparent 70%)`);
  }
  return <div ref={cardRef} className="tilt" onPointerEnter={onMove} onPointerDown={onMove}
    onPointerMove={onMove} onPointerLeave={onLeave} onPointerCancel={onLeave}
    onPointerUp={e => { if (e.pointerType !== 'mouse') onLeave(); }}>
    {children}
  </div>;
}

function TicketCard({profile}: {profile: HTMLElement}) {
  const slot = useRef<HTMLDivElement>(null);
  const reduced = useSyncExternalStore(subscribe, () => motion.matches);
  useLayoutEffect(() => {
    const parent = profile.parentElement!;
    slot.current!.append(profile);
    return () => { parent.append(profile); };
  }, [profile]);
  return <div ref={slot}>
    {createPortal(<>
      {!reduced && <Dithering speed={0.4}/>}
      <div className="glare" aria-hidden="true"/>
    </>, profile)}
  </div>;
}

const mount = document.querySelector<HTMLElement>('.ticket-mount');
const profile = document.querySelector<HTMLElement>('.pass');
if (mount && profile) {
  createRoot(mount).render(<TiltCard><TicketCard profile={profile}/></TiltCard>);
}
