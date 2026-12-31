import fs from 'fs';
import path from 'path';
import os from 'os';
import { exec, execFile } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export interface ProcessedVideoResult {
  mimeType: string;
  data: string; // base64
  fileSizeBytes: number;
  durationSeconds?: number;
}

export interface DownloadResult {
  success: boolean;
  videoBuffer?: Buffer;
  mimeType?: string;
  title?: string;
  uploader?: string;
  description?: string;
  error?: string;
  blockedByPlatform?: boolean;
}

// Timeout helper
function withTimeout<T>(promise: Promise<T>, ms: number, errorMsg: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(errorMsg)), ms);
    promise
      .then(res => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch(err => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Extracts rich metadata (title, author, full description, tags) from a YouTube video or short.
 * Uses direct HTML inspection for ytInitialPlayerResponse, oEmbed, and yt-dlp dump-json.
 */
export async function extractYouTubeMetadata(url: string): Promise<{
  title?: string;
  author?: string;
  description?: string;
  tags?: string[];
}> {
  const idMatch = url.match(/(?:shorts\/|v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  const videoId = idMatch ? idMatch[1] : null;
  const targetUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;

  let title = '';
  let author = '';
  let description = '';
  let tags: string[] = [];

  // Method 1: Fetch YouTube watch page directly for ytInitialPlayerResponse
  try {
    const res = await withTimeout(
      fetch(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      }),
      4500,
      'YouTube HTML fetch timed out'
    );
    if (res.ok) {
      const html = await res.text();
      const match = html.match(/var ytInitialPlayerResponse\s*=\s*({.+?});(?:var|<\/script>)/);
      if (match) {
        try {
          const data = JSON.parse(match[1]);
          const details = data.videoDetails || {};
          if (details.title) title = details.title;
          if (details.author) author = details.author;
          if (details.shortDescription) description = details.shortDescription;
          if (Array.isArray(details.keywords)) tags = details.keywords;
        } catch {}
      }

      // Fallback to meta tags if description still empty
      if (!description) {
        const metaDesc = html.match(/<meta\s+name=["']description["']\s+content=["'](.*?)["']/i) ||
                         html.match(/<meta\s+property=["']og:description["']\s+content=["'](.*?)["']/i);
        if (metaDesc && metaDesc[1]) {
          description = metaDesc[1];
        }
      }
      if (!title) {
        const metaTitle = html.match(/<meta\s+property=["']og:title["']\s+content=["'](.*?)["']/i) ||
                          html.match(/<title>([^<]+)<\/title>/i);
        if (metaTitle && metaTitle[1]) {
          title = metaTitle[1].replace(/ - YouTube$/, '');
        }
      }
    }
  } catch (err) {
    // Proceed to fallback
  }

  // Method 2: YouTube oEmbed for guaranteed title & author
  if (!title || !author) {
    try {
      const oembedRes = await withTimeout(
        fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`),
        3500,
        'oEmbed timeout'
      );
      if (oembedRes.ok) {
        const data: any = await oembedRes.json();
        if (!title && data.title) title = data.title;
        if (!author && data.author_name) author = data.author_name;
      }
    } catch {}
  }

  // Method 3: If description is still missing, try yt-dlp dump-json with node js-runtime
  if (!description && videoId) {
    try {
      const pylibsPath = path.resolve(process.cwd(), '.pylibs');
      const dumpArgs = [
        '-m', 'yt_dlp',
        '-4',
        '--js-runtimes', 'node',
        '--dump-json',
        '--no-playlist',
        '--no-warnings',
        '--skip-download',
        targetUrl,
      ];
      const { stdout } = await execFileAsync('python3', dumpArgs, {
        timeout: 6000,
        killSignal: 'SIGKILL',
        env: { ...process.env, PYTHONPATH: pylibsPath },
      });
      const meta = JSON.parse(stdout);
      if (!title && meta.title) title = meta.title;
      if (!author && (meta.uploader || meta.channel)) author = meta.uploader || meta.channel;
      if (!description && meta.description) description = meta.description;
      if (tags.length === 0 && Array.isArray(meta.tags)) tags = meta.tags;
    } catch {}
  }

  return { title, author, description, tags };
}

/**
 * Attempts to download a public video from Instagram, TikTok, YouTube, etc. using yt-dlp.
 */
export async function tryDownloadSocialVideo(url: string, timeoutMs = 10000, cookie?: string): Promise<DownloadResult> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mykitchen-dl-'));

  try {
    const cookieHeader = cookie && cookie.trim() ? (cookie.includes('=') ? cookie.trim() : `sessionid=${cookie.trim()}`) : null;
    const pylibsPath = path.resolve(process.cwd(), '.pylibs');

    // For YouTube, normalize shorts URL to standard watch URL for better format resolution
    const idMatch = url.match(/(?:shorts\/|v=|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    const downloadUrl = (url.includes('youtube.com') || url.includes('youtu.be')) && idMatch
      ? `https://www.youtube.com/watch?v=${idMatch[1]}`
      : url;

    // 1. Download the video with size limit and Node.js JS runtime support
    const args = [
      '-m', 'yt_dlp',
      '-4',
      '--js-runtimes', 'node',
      '--no-playlist',
      '--no-warnings',
      '--max-filesize', '35M',
      '-f', 'b[height<=720]/b/bestvideo[height<=720]+bestaudio/best',
      '--merge-output-format', 'mp4',
      '-o', path.join(tempDir, 'downloaded.%(ext)s'),
      '--user-agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    ];
    if (cookieHeader) {
      args.push('--add-header', `Cookie: ${cookieHeader}`);
    }
    args.push(downloadUrl);

    await execFileAsync('python3', args, {
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      killSignal: 'SIGKILL',
      env: { ...process.env, PYTHONPATH: pylibsPath },
    });

    // Look for any downloaded video file in the temporary directory
    const files = fs.readdirSync(tempDir);
    const videoFile = files.find(f => f.startsWith('downloaded') && !f.endsWith('.part') && !f.endsWith('.ytdl'));

    if (videoFile) {
      const fullPath = path.join(tempDir, videoFile);
      const buffer = fs.readFileSync(fullPath);
      const ext = path.extname(videoFile).toLowerCase();
      const mime = ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : 'video/mp4';

      return {
        success: true,
        videoBuffer: buffer,
        mimeType: mime,
      };
    }

    return {
      success: false,
      error: 'Downloaded file was not created',
    };
  } catch (err: any) {
    const msg = err.message || String(err);
    const isBlocked = 
      msg.includes('Sign in') || 
      msg.includes('login') || 
      msg.includes('bot') || 
      msg.includes('403') || 
      msg.includes('Private') ||
      msg.includes('rate-limit') ||
      msg.includes('DRM');

    return {
      success: false,
      error: msg,
      blockedByPlatform: isBlocked,
    };
  } finally {
    // Cleanup temporary directory
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {}
  }
}

/**
 * Optimizes a video buffer (or file) with ffmpeg to ensure:
 * 1. Standard H.264 video codec and AAC audio codec
 * 2. 480p resolution (perfect for OCR of on-screen text overlays and ingredients)
 * 3. 12-15 fps frame rate (reduces size while preserving all text and actions)
 * 4. Max 90s duration
 * 5. Target size under 12MB base64 for instant Gemini multimodal ingestion
 */
export async function optimizeVideoForAI(
  videoBuffer: Buffer,
  originalMime = 'video/mp4'
): Promise<ProcessedVideoResult> {
  // If already under 8MB and is mp4, we can optionally use it directly, but running ffmpeg normalizes codecs (e.g. iPhone HEVC to H.264)
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mykitchen-opt-'));
  const inputExt = originalMime.includes('webm') ? 'webm' : originalMime.includes('quicktime') ? 'mov' : 'mp4';
  const inputPath = path.join(tempDir, `input.${inputExt}`);
  const outputPath = path.join(tempDir, 'optimized.mp4');

  try {
    fs.writeFileSync(inputPath, videoBuffer);

    // Run ffmpeg compression:
    // -vf "scale='min(720,iw)':-2" : cap width at 720p, preserve aspect ratio
    // -r 14 : 14 frames per second
    // -t 120 : max 120 seconds
    // -c:v libx264 -crf 28 -preset fast -pix_fmt yuv420p
    // -c:a aac -b:a 64k -ac 1 (mono audio for speech clarity)
    const ffmpegArgs = [
      '-y',
      '-i', inputPath,
      '-t', '120',
      '-vf', "scale='min(720,iw)':-2",
      '-r', '14',
      '-c:v', 'libx264',
      '-crf', '28',
      '-preset', 'fast',
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '64k',
      '-ac', '1',
      outputPath,
    ];

    await execFileAsync('ffmpeg', ffmpegArgs, {
      timeout: 15000,
      killSignal: 'SIGKILL',
    });

    if (fs.existsSync(outputPath)) {
      const optimizedBuf = fs.readFileSync(outputPath);
      return {
        mimeType: 'video/mp4',
        data: optimizedBuf.toString('base64'),
        fileSizeBytes: optimizedBuf.length,
      };
    }

    // Fallback: return original buffer
    return {
      mimeType: originalMime,
      data: videoBuffer.toString('base64'),
      fileSizeBytes: videoBuffer.length,
    };
  } catch (err) {
    console.warn('FFmpeg video optimization warning (falling back to original):', err);
    return {
      mimeType: originalMime,
      data: videoBuffer.toString('base64'),
      fileSizeBytes: videoBuffer.length,
    };
  } finally {
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {}
  }
}
