# Videoduper

One looping video, shown at the same moment on every screen that opens the site.

- **`/`** is the viewer. It only plays the video. Open it on each TV.
- **`/admin`** is the remote. Sign in to upload a video, pause or play, and mute or unmute every screen at once.

## Put it on Vercel

1. Push this repository to GitHub, then import it at [vercel.com/new](https://vercel.com/new). Keep the framework as **Other** and leave the build settings empty.
2. In the project, open **Storage** and add these two, connecting each to the project:
   - **Blob**, with **public** access. It holds the video.
   - **Upstash Redis**. It holds the play, pause and mute state.
3. Open **Settings > Environment Variables** and add `ADMIN_PASSWORD`. Choose a long one, because the site is public.
4. **Redeploy**, so the project picks up the new settings.

The variables the app reads:

| Name | Added by |
| --- | --- |
| `ADMIN_PASSWORD` | You |
| `BLOB_READ_WRITE_TOKEN` | The Blob store |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`) | Upstash Redis |

If one is missing, the admin page says which.

## On each TV

1. Open the site in the TV's browser. The video starts in step with the others.
2. Press **OK** on the remote once for fullscreen. If the browser blocked the sound, the same press turns it on. Browsers require that press; a website cannot skip it.

If a TV looks out of step, open the site with `?debug=1` at the end of the address to see how far behind it is. TVs also delay their own picture by different amounts, which the site cannot measure. Turning on "game mode" usually shortens that delay.

## Video files

MP4 (H.264 with AAC sound) plays on most TVs. The limit is 500 MB, but smaller is better: files under 200 MB are downloaded once per TV and looped from that copy, while larger ones are streamed and can use data on every loop.

The video is public to anyone who has its address.

## Free plan limits

As of December 2026:

- **Video downloads:** Vercel Blob includes 10 GB a month. A 50 MB video can be downloaded about 200 times.
- **Check-ins:** each screen asks for changes every 15 seconds, or every second while the admin page is in use. Upstash includes 500,000 commands a month, which covers two screens running day and night. For more, use a paid plan or raise `SLOW_MS` in `api/state.js`.

## Run it on this computer

Needs Node 22 or newer.

```
npm install
npm run dev
```

It prints the addresses and a password. Nothing from Vercel is needed: the state is kept in memory and uploads go to `.data`. Set `ADMIN_PASSWORD` to choose the password.

```
npm test
```

## How it stays in step

Every screen gets the time from the server, then works out where in the loop it should be: `(now - start) % duration`. Screens never talk to each other, so one that joins late or loses its connection lands in the right place. Small errors are fixed by playing slightly faster or slower, and large ones by jumping.

| File | Job |
| --- | --- |
| `index.html`, `script.js`, `style.css` | Viewer. ES5 and older CSS only, for old TV browsers |
| `admin/` | Admin page |
| `sync.js` | Timing rules, shared by the pages and the server |
| `api/` | Server endpoints |
| `dev/server.js` | Local server |

`admin/blob-client.js` is the upload function from `@vercel/blob`, bundled so the admin page loads no code from other sites. After updating that package, rebuild it:

```
echo "export { upload } from '@vercel/blob/client'" | npx esbuild --bundle --minify --format=esm --platform=browser --target=es2020 --outfile=admin/blob-client.js
```
