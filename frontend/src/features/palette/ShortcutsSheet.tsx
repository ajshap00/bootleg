import { IconButton } from '../../ui/IconButton';
import { Dialog } from './Dialog';
import { SHORTCUT_GROUPS } from './shortcuts';

function Key({ children }: { children: string }) {
  return (
    <kbd className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm border border-line-strong bg-surface-high px-1.5 text-micro font-semibold text-fg-2">
      {children}
    </kbd>
  );
}

export function ShortcutsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts" className="max-w-[560px]">
      <div className="flex items-center justify-between py-1 pr-1 pl-5">
        <h2 className="text-sub font-bold text-fg">Keyboard shortcuts</h2>
        <IconButton icon="close" label="Close" onClick={onClose} />
      </div>
      <div className="grid gap-x-8 gap-y-5 overflow-y-auto px-5 pb-5 sm:grid-cols-2">
        {SHORTCUT_GROUPS.map((g) => (
          <section key={g.title}>
            <h3 className="mb-2 text-caption font-semibold uppercase tracking-wide text-fg-3">{g.title}</h3>
            <ul className="flex flex-col gap-1.5">
              {g.items.map((it) => (
                <li key={it.label + it.keys.join('')} className="flex items-center justify-between gap-3">
                  <span className="text-body text-fg">{it.label}</span>
                  <span className="flex shrink-0 gap-1">
                    {it.keys.map((k) => (
                      <Key key={k}>{k}</Key>
                    ))}
                    {it.or && (
                      <>
                        <span className="self-center px-0.5 text-micro text-fg-3">or</span>
                        {it.or.map((k) => (
                          <Key key={k}>{k}</Key>
                        ))}
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
