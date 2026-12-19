import { createRoot } from 'react-dom/client';
import { BellRing, HugeBellRing, HugeRepeat, Info, ZeroIcon } from '@zero/framework/icons';

createRoot(document.getElementById('root')!).render(
  <div style={{ color: 'rgb(22, 68, 111)', display: 'flex', gap: 24 }}>
    <BellRing aria-label="Lucide" animateOnHover size={24} />
    <HugeBellRing aria-label="Hugeicons" animateOnTap size={28} />
    <ZeroIcon name="hugeicons-bell-ring" aria-label="Registry" size={20} />
    <Info aria-label="Info" animateOnHover="path" />
    <HugeRepeat aria-label="Repeat" animateOnHover="path-loop" />
  </div>,
);
