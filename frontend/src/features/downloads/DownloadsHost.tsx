import { useEffect } from 'react';
import { initDownloads } from './manager';

/** Mounted once in the shell: reconciles the index with Cache Storage and resumes downloads. */
export function DownloadsHost() {
  useEffect(() => {
    void initDownloads();
  }, []);
  return null;
}
