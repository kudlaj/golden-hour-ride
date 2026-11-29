// Page helpers: elements, canvases, and loading scripts, images and folder listings.
export const $ = id => document.getElementById(id);
export const canvas2d = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; };
export const addScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('missing ' + src)); document.head.append(s); });
export const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('missing ' + src)); i.src = src; });
// The folders in dir (workouts/, routes/), leaving out those starting with _. A web server can't be asked for a folder's
// contents, so the list comes from dir/index.json, which deploy.sh writes, or else from the folder listing a local server
// such as python's http.server shows.
export async function listFolders(dir) {
  const r = await fetch(dir + 'index.json', { cache: 'no-cache' });
  if (r.ok) return r.json();
  return foldersInListing(await (await fetch(dir, { cache: 'no-cache' })).text());
}
export function foldersInListing(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...new Set([...doc.querySelectorAll('a[href]')].map(a => decodeURIComponent(a.getAttribute('href')))
    .filter(h => /^[^/_.?#][^/?#]*\/$/.test(h)).map(h => h.slice(0, -1)))].sort();
}
