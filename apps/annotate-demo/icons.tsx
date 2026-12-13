const paths = {
  file: <path d="M14 2.75H6A1.75 1.75 0 0 0 4.25 4.5v15A1.75 1.75 0 0 0 6 21.25h12a1.75 1.75 0 0 0 1.75-1.75V8.5ZM14 3v5.5h5.5M8 13h8m-8 3.5h5" />,
  saved: <path d="M5 12.5 9.5 17 19 7" />,
  prev: <path d="m14.5 6-6 6 6 6" />,
  next: <path d="m9.5 6 6 6-6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  continuous: <path d="M5 2v3h14V2M5 22v-3h14v3M5 8.5h14v7H5z" />,
  single: <rect x="5" y="3" width="14" height="18" rx="1.5"/>,
  text: <path d="M8 4c2 0 3 .3 4 1.5C13 4.3 14 4 16 4M8 20c2 0 3-.3 4-1.5 1 1.2 2 1.5 4 1.5M12 5.5v13M9.5 12h5" />,
  box: <path d="M7 3.5H5a1.5 1.5 0 0 0-1.5 1.5v2m7-3.5h3M17 3.5h2A1.5 1.5 0 0 1 20.5 5v2m0 3.5v3m0 3.5v2a1.5 1.5 0 0 1-1.5 1.5h-2m-3.5 0h-3M7 20.5H5A1.5 1.5 0 0 1 3.5 19v-2m0-3.5v-3" />,
  notes: <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5.5 3V17A2 2 0 0 1 3 16V6a2 2 0 0 1 2-2Zm2.5 5h9m-9 4H14" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  highlight: <path d="m3 16 3-3 5 5-3 3H3v-5Zm3-3L17 2l5 5-11 11" />,
  trash: <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />,
  send: <path d="M12 19V5m-6 6 6-6 6 6" />,
  edit: <path d="m4 16 12-12 4 4-12 12-5 1zM14 6l4 4" />,
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className={'icon ' + name} viewBox="0 0 24 24" aria-hidden="true">{paths[name]}</svg>;
}
