const { createClient } = require('@supabase/supabase-js');
const config = require('./config');
const { HttpError } = require('./utils');

// Clean the values (remove spaces, quotes, trailing slash)
const clean = (v) => String(v || '').trim().replace(/^["']|["']$/g, '');
const supabaseUrl = clean(config.supabaseUrl).replace(/\/+$/, '');
const supabaseKey = clean(config.supabaseKey);

// Early warnings for the most common mistakes
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl)) {
  console.warn('[storage] SUPABASE_URL looks wrong. It must be like https://YOUR-REF.supabase.co (not the postgres connection string).');
}
if (!(supabaseKey.startsWith('eyJ') && supabaseKey.split('.').length === 3) && !supabaseKey.startsWith('sb_secret_')) {
  console.warn('[storage] The service key is NOT a valid key. Copy the "service_role" key (starts with eyJ...) or the "secret" key (sb_secret_...) from Supabase -> Project Settings -> API. Do not use the anon/publishable key or the DB password.');
}

const sb = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });
const publicPrefix = `${supabaseUrl}/storage/v1/object/public/${config.bucket}/`;

// Makes sure the public photo bucket exists. Prints the result so problems are easy to see.
async function ensureBucket() {
  try {
    const { data: list, error } = await sb.storage.listBuckets();
    if (error) {
      console.warn('[storage] Could not reach Supabase Storage:', error.message, '\n          Check SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in server/.env');
      return false;
    }
    const found = (list || []).find((b) => b.name === config.bucket);
    if (!found) {
      const { error: e2 } = await sb.storage.createBucket(config.bucket, { public: true });
      if (e2) {
        console.warn(`[storage] Could not create bucket "${config.bucket}":`, e2.message, '\n          Create a PUBLIC bucket with that name in Supabase -> Storage.');
        return false;
      }
      console.log(`[storage] Bucket "${config.bucket}" created (public).`);
    } else if (!found.public) {
      await sb.storage.updateBucket(config.bucket, { public: true });
      console.log(`[storage] Bucket "${config.bucket}" switched to public.`);
    } else {
      console.log(`[storage] Bucket "${config.bucket}" is ready.`);
    }
    return true;
  } catch (e) {
    console.warn('[storage] Storage check failed:', e.message || e);
    return false;
  }
}

async function uploadBuffer(path, buffer, contentType) {
  const put = () => sb.storage.from(config.bucket).upload(path, buffer, { contentType, upsert: false });
  let { error } = await put();
  if (error && /not\s*found/i.test(error.message || '')) {
    // bucket missing: create it and try once more
    if (await ensureBucket()) ({ error } = await put());
  }
  if (error) {
    console.error('[storage] Upload failed:', error.message || error);
    const e = new HttpError(502, 'storage_error');
    e.detail = error.message || String(error);
    throw e;
  }
  return sb.storage.from(config.bucket).getPublicUrl(path).data.publicUrl;
}

// best-effort cleanup of files we own
async function removeByUrls(urls = []) {
  const paths = urls.filter((u) => typeof u === 'string' && u.startsWith(publicPrefix)).map((u) => u.slice(publicPrefix.length));
  if (!paths.length) return;
  try {
    await sb.storage.from(config.bucket).remove(paths);
  } catch (_) {
    /* ignore */
  }
}

const isOurUrl = (u) => typeof u === 'string' && u.startsWith(publicPrefix);

module.exports = { ensureBucket, uploadBuffer, removeByUrls, isOurUrl, publicPrefix };