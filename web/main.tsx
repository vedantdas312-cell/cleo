import { useRef } from 'react';
import { createRoot } from 'react-dom/client';
import HalftoneWordmarkFooter from '@/components/ui/halftone-wordmark-footer';
import { MessageCircleIcon, type MessageCircleIconHandle } from '@/components/ui/message-circle';
import './styles.css';

const directLink = 'sms:+14157188445';

function App() {
  const icon = useRef<MessageCircleIconHandle>(null);
  return <div className="page">
    <div className="wordmark">
      <HalftoneWordmarkFooter as="header" wordmark="teya" label="" meta="" columns={[]} backToTop={false}
        className="landing-wordmark" palette={{ background: '#ffffff', ink: '#2458e6', warm: '#1439ad' }}
        height="clamp(145px, 36vw, 240px)" crop={0} dotGap={4} grain={0} />
    </div>
    <main>
      <p className="intro">Your AI contract assistant</p>
      <h1>She redlines.<br />You can ask her why.</h1>
      <div className="description">
        <p>Teya redlines your contracts. Text her anytime to ask about a change.</p>
        <p>Ask for a voice note explaining a clause, or share a set of documents through your private Google Drive folder.</p>
      </div>
      <a className="text-button" href={directLink}
        onMouseEnter={() => icon.current?.startAnimation()} onMouseLeave={() => icon.current?.stopAnimation()}
        onFocus={() => icon.current?.startAnimation()} onBlur={() => icon.current?.stopAnimation()}>
        <MessageCircleIcon ref={icon} size={22} /> <span>Text Teya</span><span className="arrow" aria-hidden="true">↗</span>
      </a>
      <p className="hint">Opens Messages. Just say hello.</p>
      <details className="fallback"><summary>Messages didn’t open?</summary>
        <p>Text Teya directly at <a href={directLink}>+1 (415) 718-8445</a>.</p>
      </details>
      <p className="install-note">On-screen summoning requires a local <a href="https://github.com/vedantdas312-cell/cleo">GitHub install</a> (no Apple developer licence yet).</p>
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
