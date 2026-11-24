import type { SpotifyHistoryImport } from '../../api/types';

/** POST multipart `files` with XHR, since fetch reports no upload progress. */
export function uploadHistory(files: File[], onProgress: (fraction: number) => void): Promise<SpotifyHistoryImport> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const body = new FormData();
    for (const f of files) body.append('files', f);
    xhr.open('POST', '/api/import/spotify-history');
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
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as SpotifyHistoryImport);
      const d = (data ?? {}) as { message?: unknown; detail?: unknown };
      const msg = typeof d.message === 'string' ? d.message : typeof d.detail === 'string' ? d.detail : `Upload failed (${xhr.status})`;
      reject(new Error(msg));
    };
    xhr.onerror = () => reject(new Error("Couldn't reach the server. Check your connection and try again."));
    xhr.send(body);
  });
}
