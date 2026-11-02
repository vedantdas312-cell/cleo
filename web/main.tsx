import { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import HalftoneWordmarkFooter from '@/components/ui/halftone-wordmark-footer';
import { MessageCircleIcon, type MessageCircleIconHandle } from '@/components/ui/message-circle';
import './styles.css';

// Provider-generated public join link. Sending this once routes the shared line to Cleo.
const joinLink = 'sms:+17796251378?body=Hi!%20(K-Q9C4YM)';

function App() {
  const icon = useRef<MessageCircleIconHandle>(null);
  return <div className="page">
    <header className="masthead"><span className="brand">cleo</span><span className="eyebrow">A little clarity goes a long way.</span></header>
    <main>
      <span className="eyebrow intro">Contracts, in conversation.</span>
      <h1>Let’s talk<br />it through.</h1>
      <p className="description">Send Cleo a contract. Work through the redlines.<br className="desktop-break" /> Bring her into the call when you’re ready.</p>
      <a className="text-button" href={joinLink}
        onMouseEnter={() => icon.current?.startAnimation()} onMouseLeave={() => icon.current?.stopAnimation()}
        onFocus={() => icon.current?.startAnimation()} onBlur={() => icon.current?.stopAnimation()}>
        <MessageCircleIcon ref={icon} size={22} /> <span>Text Cleo</span><span className="arrow" aria-hidden="true">↗</span>
      </a>
      <p className="hint">Opens Messages. Send the prefilled hello to start.</p>
      <details className="fallback"><summary>Messages didn’t open?</summary>
        <p>On your phone, text <strong>Hi! (K-Q9C4YM)</strong> to <a href="sms:+17796251378">+1 779 625 1378</a>.<br />Keep the code in your first message so it reaches Cleo.</p>
      </details>
    </main>
    <HalftoneWordmarkFooter wordmark="cleo" label="Your next conversation starts here."
      meta="Text. Review. Talk it through." columns={[]} backToTop={false} preset="paper"
      palette={{ ink: '#2e3930', warm: '#db6546' }} height="clamp(230px, 36vw, 470px)" crop={0.13} dotGap={5} grain={0.25} />
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
