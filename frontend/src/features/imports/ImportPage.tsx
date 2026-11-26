import { PageHeader } from '../../ui/PageHeader';
import { toast } from '../../ui/toast';
import { useImportStore } from './importStore';
import { ReviewScreen } from './ReviewScreen';
import { AppleMusicCard } from './AppleMusicCard';
import { SoundcloudImportCard } from './SoundcloudImportCard';
import { SpotifyHistoryCard } from './SpotifyHistoryCard';
import { SpotifyImportCard } from './SpotifyImportCard';
import { YoutubeImportCard } from './YoutubeImportCard';
import { YoutubeTakeoutCard } from './YoutubeTakeoutCard';
import { useDocumentTitle } from '../../ui/useDocumentTitle';

/** /import */
export function ImportPage() {
  useDocumentTitle('Import');
  const preview = useImportStore((s) => s.preview);

  if (preview) {
    const onBack = () => {
      const { decisions, name, source, clear, restore } = useImportStore.getState();
      const snapshot = { preview, decisions, name, source };
      clear();
      if (Object.keys(decisions).length > 0) {
        toast('Review discarded', { action: { label: 'Undo', onClick: () => restore(snapshot) } });
      }
    };
    return <ReviewScreen preview={preview} onBack={onBack} />;
  }

  return (
    <div className="pb-8">
      <div className="px-4 pt-[calc(var(--safe-top)+8px)] lg:px-8 lg:pt-8">
        <PageHeader title="Import" />
      </div>
      <div className="grid gap-4 px-4 lg:max-w-5xl lg:grid-cols-2 lg:px-8">
        <YoutubeImportCard />
        <SpotifyImportCard />
        <SpotifyHistoryCard />
        <SoundcloudImportCard />
        <YoutubeTakeoutCard />
        <AppleMusicCard />
      </div>
    </div>
  );
}
