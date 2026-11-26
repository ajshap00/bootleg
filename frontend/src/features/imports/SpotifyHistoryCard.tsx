import { HistoryImport } from './HistoryImport';

/** Spotify privacy-data download → real play history (stats, history list). */
export function SpotifyHistoryCard() {
  return (
    <div className="flex flex-col gap-4 rounded-lg bg-surface-high p-5">
      <div>
        <h2 className="text-heading font-bold text-fg">Spotify listening history</h2>
        <p className="mt-1 text-caption text-fg-2">
          Bring your Spotify plays into Stats and History, with their original dates.
        </p>
        <ol className="mt-3 flex list-decimal flex-col gap-1 pl-5 text-caption text-fg-2 marker:text-fg-3">
          <li>In Spotify, open Account → Privacy settings → Download your data.</li>
          <li>
            Request <span className="font-semibold text-fg">Extended streaming history</span> (every year, can take up to 30 days)
            or <span className="font-semibold text-fg">Account data</span> (last year only, about 5 days).
          </li>
          <li>When the email arrives, drop the .zip here, or the .json files inside it.</li>
        </ol>
      </div>
      <HistoryImport
        kind="history"
        undoPath="/api/import/spotify-history"
        accept=".zip,.json,application/zip,application/json"
        accepted={/\.(zip|json)$/i}
        wrongFiles="Choose the .zip from Spotify, or the .json files inside it."
        dropLabel="Choose Spotify history files"
        dropHint="The Spotify .zip, or one or more .json files"
        other={['podcast or other row', 'podcasts or other rows']}
        undoText="Every play imported from Spotify is removed from your stats and history. Plays from BOOTLEG stay."
      />
    </div>
  );
}
