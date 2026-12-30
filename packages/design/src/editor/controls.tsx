import type { ComponentProps } from 'react';

const paths = {
  back: 'M14 6l-6 6 6 6',
  select: 'M4 3l16 7-7 2.5L10 20z',
  move: 'M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4m12-8 4 4-4 4',
  hand: 'M7 12V5a1.6 1.6 0 0 1 3.2 0v6-8a1.6 1.6 0 0 1 3.2 0v8-6a1.6 1.6 0 0 1 3.2 0v7-4a1.6 1.6 0 0 1 3.2 0v6a7.5 7.5 0 0 1-13.3 4.7L2 12.6c-1.1-1.8 1-3.1 2.2-2L7 13.2z',
  pick: 'M20.7 11.7a8.7 8.7 0 0 1-8.8 8.7H3.2v-8.7a8.75 8.75 0 0 1 17.5 0zM8.5 10h7M8.5 14h4',
  interact: 'M6 4.5c0-1 .9-1.5 1.8-1L20 11c.8.5.8 1.5 0 2L7.8 20.5c-.9.5-1.8 0-1.8-1z',
  settings: 'M3 7h10m6 0h2M3 17h2m6 0h10M19 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M11 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  fit: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
  close: 'M5 5l14 14M5 19L19 5',
  plus: 'M5 12h14M12 5v14', minus: 'M5 12h14', down: 'M6 9l6 6 6-6',
  board: 'M7 3v18M17 3v18M3 7h18M3 17h18',
  reset: 'M4 5v6h6M4 11a8 8 0 1 1 1.5 6',
};

type IconName = keyof typeof paths;
export function Icon({ name }: { name: IconName }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill={name === 'select' ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

export function Tool({ icon, title, ...rest }: ComponentProps<'button'> & { icon: IconName; title: string }) {
  return <button type="button" title={title} aria-label={title} {...rest}><Icon name={icon} /></button>;
}
