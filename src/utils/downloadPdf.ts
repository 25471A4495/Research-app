import { apiClient } from '../services/api.ts';

/**
 * Downloads a user-owned PDF via the authenticated backend streaming proxy.
 * Uses Axios with the Firebase Bearer token (never bare anchor links or window.open).
 */
export async function downloadAuthenticatedPdf(
  documentId: number,
  originalFilename: string
): Promise<void> {
  const response = await apiClient.get<Blob>(`/documents/${documentId}/download`, {
    responseType: 'blob',
  });

  const blob = new Blob([response.data], { type: 'application/pdf' });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = originalFilename.toLowerCase().endsWith('.pdf')
    ? originalFilename
    : `${originalFilename}.pdf`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Give the browser a moment to start the download before releasing the blob URL.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

/**
 * Computes lowercase hex SHA-256 in the browser using Web Crypto API.
 * Returns undefined if Web Crypto is unavailable.
 */
export async function computeFileSha256Hex(file: File): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  const arrayBuffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', arrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Streams a file directly to a Google Cloud Storage resumable upload session URL
 * with upload progress tracking.
 */
export function putFileToResumableSession(
  uploadSessionUrl: string,
  file: File,
  onProgress: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadSessionUrl, true);
    xhr.setRequestHeader('Content-Type', 'application/pdf');

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        onProgress(Math.round((evt.loaded * 100) / evt.total));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
      } else {
        reject(new Error(`Resumable cloud upload failed (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error during resumable cloud upload. Please retry.'));
    };

    xhr.onabort = () => {
      reject(new Error('Upload was cancelled.'));
    };

    xhr.send(file);
  });
}
