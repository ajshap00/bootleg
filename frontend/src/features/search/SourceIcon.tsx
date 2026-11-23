import { Icon } from '../../ui/Icons';
import { sourceName } from './rank';
import type { SourceKind } from './rank';

/** Tiny monochrome mark for where a result comes from. */
export function SourceIcon({ source, size = 13, className }: { source: SourceKind; size?: number; className?: string }) {
  return <Icon name={source} size={size} className={className} role="img" aria-label={sourceName[source]} aria-hidden={undefined} />;
}
