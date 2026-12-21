// api/generate.js
// Vercel Node.js Function / Netlify Functions compatible
//
// Environment variables:
// VIDEO_API_KEY  — секретный ключ видеопровайдера
// VIDEO_API_URL  — URL API видеопровайдера
//
// API routes expected from provider:
// POST   {VIDEO_API_URL}/videos
// GET    {VIDEO_API_URL}/videos/{jobId}
// POST   {VIDEO_API_URL}/videos/{jobId}/cancel
//
// Client requests:
// POST /api/generate
// { action: "generate", prompt, model, resolution, duration, prime, reference }
//
// POST /api/generate
// { action: "status", jobId }
//
// POST /api/generate
// { action: "cancel", jobId }

'use strict';

const MAX_PROMPT_LENGTH = 4000;
const MAX_REFERENCE_SIZE = 10 * 1024 * 1024;

const ALLOWED_MODELS = new Set([
  'HappyWan',
  'Kling 4.5',
  'Seedance 2.5'
]);

const ALLOWED_RESOLUTIONS = new Set([
  '480p',
  '720p',
  '1080p'
]);

const ALLOWED_DURATIONS = new Set([
  5,
  15,
  30,
  45
]);

// --------------------------------------------------
// JSON RESPONSE
// --------------------------------------------------

function json(res, status, body) {
  res.statusCode = status;

  res.setHeader(
    'Content-Type',
    'application/json; charset=utf-8'
  );

  res.setHeader(
    'Cache-Control',
    'no-store'
  );

  res.end(
    JSON.stringify(body)
  );
}

// --------------------------------------------------
// SERVER CONFIGURATION
// --------------------------------------------------

function getBaseUrl() {
  const value = process.env.VIDEO_API_URL;

  if (!value) {
    throw new Error(
      'На сервере не настроена переменная VIDEO_API_URL.'
    );
  }

  let url;

  try {
    url = new URL(value);
  } catch (_) {
    throw new Error(
      'VIDEO_API_URL имеет некорректный формат.'
    );
  }

  if (
    url.protocol !== 'https:' &&
    url.protocol !== 'http:'
  ) {
    throw new Error(
      'VIDEO_API_URL должен быть HTTP(S)-адресом.'
    );
  }

  return url.toString().replace(/\/+$/, '');
}

function getKey() {
  const key = process.env.VIDEO_API_KEY;

  if (!key) {
    throw new Error(
      'На сервере не настроена переменная VIDEO_API_KEY.'
    );
  }

  return key;
}

// --------------------------------------------------
// REQUEST VALIDATION
// --------------------------------------------------

function validate(body) {
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    return 'Тело запроса должно быть JSON-объектом.';
  }

  if (
    !['generate', 'status', 'cancel'].includes(
      body.action
    )
  ) {
    return 'Неизвестное действие API.';
  }

  // GENERATE

  if (body.action === 'generate') {
    if (
      typeof body.prompt !== 'string' ||
      !body.prompt.trim()
    ) {
      return 'Промпт обязателен.';
    }

    if (
      body.prompt.length >
      MAX_PROMPT_LENGTH
    ) {
      return (
        `Промпт не должен превышать ` +
        `${MAX_PROMPT_LENGTH} символов.`
      );
    }

    if (
      !ALLOWED_MODELS.has(body.model)
    ) {
      return 'Выбрана неподдерживаемая модель.';
    }

    if (
      !ALLOWED_RESOLUTIONS.has(
        body.resolution
      )
    ) {
      return 'Выбрано неподдерживаемое разрешение.';
    }

    if (
      !ALLOWED_DURATIONS.has(
        Number(body.duration)
      )
    ) {
      return 'Выбрана неподдерживаемая длительность.';
    }

    if (
      typeof body.prime !== 'boolean'
    ) {
      return 'Параметр prime должен быть boolean.';
    }

    if (
      body.reference != null &&
      typeof body.reference !== 'string'
    ) {
      return 'Референс должен быть строкой data URL.';
    }

    if (
      typeof body.reference === 'string' &&
      !/^data:image\/(png|jpeg|webp);base64,/.test(
        body.reference
      )
    ) {
      return (
        'Референс должен быть изображением ' +
        'PNG, JPEG или WebP в формате data URL.'
      );
    }

    if (
      typeof body.reference === 'string' &&
      body.reference.length >
      MAX_REFERENCE_SIZE * 1.4
    ) {
      return (
        'Референс слишком большой. ' +
        'Максимальный размер — 10 МБ.'
      );
    }
  }

  // STATUS / CANCEL

  if (
    body.action === 'status' ||
    body.action === 'cancel'
  ) {
    if (
      typeof body.jobId !== 'string' ||
      !body.jobId.trim() ||
      body.jobId.length > 200
    ) {
      return 'Некорректный jobId.';
    }

    if (
      !/^[a-zA-Z0-9._:-]+$/.test(
        body.jobId
      )
    ) {
      return 'Недопустимый формат jobId.';
    }
  }

  return null;
}

// --------------------------------------------------
// PROVIDER REQUEST
// --------------------------------------------------

async function providerFetch(
  path,
  options = {}
) {
  const base = getBaseUrl();
  const key = getKey();

  const response = await fetch(
    base + path,
    {
      ...options,

      headers: {
        Authorization: `Bearer ${key}`,

        'Content-Type':
          'application/json',

        Accept:
          'application/json',

        ...(options.headers || {})
      }
    }
  );

  const text = await response.text();

  let data;

  try {
    data = text
      ? JSON.parse(text)
      : {};
  } catch (_) {
    data = {
      message: text.slice(0, 500)
    };
  }

  if (!response.ok) {
    const message =
      data.error ||
      data.message ||
      `Провайдер вернул HTTP ${response.status}`;

    const err = new Error(message);

    err.status =
      response.status >= 500
        ? 502
        : 400;

    throw err;
  }

  return data;
}

// --------------------------------------------------
// REFERENCE IMAGE
// --------------------------------------------------

function parseReference(dataUrl) {
  if (!dataUrl) {
    return null;
  }

  const match = dataUrl.match(
    /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/
  );

  if (!match) {
    throw new Error(
      'Некорректный формат референса.'
    );
  }

  const ext =
    match[1] === 'jpeg'
      ? 'jpg'
      : match[1];

  return {
    mimeType: `image/${match[1]}`,
    extension: ext,
    base64: match[2]
  };
}

// --------------------------------------------------
// MAIN HANDLER
// --------------------------------------------------

async function handler(req, res) {

  // METHOD

  if (req.method !== 'POST') {
    res.setHeader(
      'Allow',
      'POST'
    );

    return json(
      res,
      405,
      {
        error: 'Используйте POST.'
      }
    );
  }

  // PARSE BODY

  let body = req.body;

  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (_) {
      return json(
        res,
        400,
        {
          error: 'Некорректный JSON.'
        }
      );
    }
  }

  // VALIDATION

  const problem = validate(body);

  if (problem) {
    return json(
      res,
      400,
      {
        error: problem
      }
    );
  }

  try {

    // --------------------------------------------
    // GENERATE VIDEO
    // --------------------------------------------

    if (
      body.action === 'generate'
    ) {

      const reference =
        parseReference(
          body.reference
        );

      const payload = {
        prompt:
          body.prompt.trim(),

        model:
          body.model,

        resolution:
          body.resolution,

        duration:
          Number(body.duration),

        prime:
          body.prime,

        reference_image:
          reference
            ? (
                `data:${reference.mimeType};base64,` +
                reference.base64
              )
            : null
      };

      const result =
        await providerFetch(
          '/videos',
          {
            method: 'POST',

            body: JSON.stringify(
              payload
            )
          }
        );

      const jobId =
        result.id ||
        result.job_id ||
        result.jobId;

      if (!jobId) {
        return json(
          res,
          502,
          {
            error:
              'API провайдера не вернул ID задачи.'
          }
        );
      }

      return json(
        res,
        200,
        {
          jobId: String(jobId),

          status:
            result.status ||
            'queued',

          stage:
            result.stage ||
            'Задача отправлена провайдеру.'
        }
      );
    }

    // --------------------------------------------
    // CHECK VIDEO STATUS
    // --------------------------------------------

    if (
      body.action === 'status'
    ) {

      const result =
        await providerFetch(
          `/videos/${encodeURIComponent(body.jobId)}`,
          {
            method: 'GET'
          }
        );

      const status =
        String(
          result.status ||
          'processing'
        ).toLowerCase();

      const videoUrl =
        result.video_url ||
        result.videoUrl ||
        (
          result.output &&
          result.output.video_url
        ) ||
        (
          result.output &&
          result.output.url
        ) ||
        null;

      return json(
        res,
        200,
        {
          jobId:
            body.jobId,

          status:
            status,

          stage:
            result.stage ||
            result.message ||
            (
              result.progress != null
                ? `Рендер: ${result.progress}%`
                : status
            ),

          progress:
            result.progress ?? null,

          videoUrl:
            videoUrl,

          error:
            result.error || null
        }
      );
    }

    // --------------------------------------------
    // CANCEL VIDEO TASK
    // --------------------------------------------

    if (
      body.action === 'cancel'
    ) {

      const result =
        await providerFetch(
          `/videos/${encodeURIComponent(body.jobId)}/cancel`,
          {
            method: 'POST',

            body: JSON.stringify({})
          }
        );

      return json(
        res,
        200,
        {
          jobId:
            body.jobId,

          status:
            result.status ||
            'cancelled',

          stage:
            result.message ||
            'Запрос отмены отправлен провайдеру.'
        }
      );
    }

  } catch (error) {

    const status =
      Number(error.status) ||
      502;

    return json(
      res,
      status,
      {
        error:
          error.message ||
          'Ошибка обращения к видео-провайдеру.'
      }
    );
  }
}

// --------------------------------------------------
// EXPORT
// --------------------------------------------------

module.exports = handler;
