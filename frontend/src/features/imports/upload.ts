import type { SpotifyHistoryImport } from '../../api/types';

/** POST multipart `files` to the Spotify history import (see `uploadFiles`). */
export function uploadHistory(files: File[], onProgress: (fraction: number) => void): Promise<SpotifyHistoryImport> {
  return uploadFiles<SpotifyHistoryImport>('/api/import/spotify-history', files, onProgress);
}

/** POST multipart `files` with XHR, since fetch reports no upload progress. */
export function uploadFiles<T>(path: string, files: File[], onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const body = new FormData();
    for (const f of files) body.append('files', f);
    xhr.open('POST', path);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      const d = (data ?? {}) as { message?: unknown; detail?: unknown };
      const msg = typeof d.message === 'string' ? d.message : typeof d.detail === 'string' ? d.detail : `Upload failed (${xhr.status})`;
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error("Couldn't reach the server. Check your connection and try again."));
    xhr.send(body);
  });
}
