// api/generate.js
// Netlify Function: /.netlify/functions/generate
// fal.ai Queue API: https://queue.fal.run
//
// Environment variables:
// VIDEO_API_KEY  = fal.ai API key
// VIDEO_API_URL  = Full fal.ai model endpoint URL
//
// Example VIDEO_API_URL:
// https://queue.fal.run/fal-ai/kling-video/v2.5-turbo/pro/text-to-video
//
// Supported actions:
// POST { action: "generate", prompt, model, resolution, duration, prime, reference_image }
// POST { action: "status", jobId }
// POST { action: "cancel", jobId }

const FAL_API_KEY = process.env.VIDEO_API_KEY;
const FAL_API_URL = ['https:/', 'queue.fal.run', 'fal-ai', 'kling-video', 'v2.5-turbo', 'pro', 'text-to-video'].join('/');

const ALLOWED_METHODS = ["POST", "OPTIONS"];

const ALLOWED_RESOLUTIONS = ["480p", "720p", "1080p"];

const ALLOWED_DURATIONS = [5, 15, 30, 45];

const MAX_PROMPT_LENGTH = 10000;

const MAX_REFERENCE_IMAGE_SIZE = 15 * 1024 * 1024;

const REQUEST_TIMEOUT_MS = 120000;

// --------------------------------------------------
// Netlify Function entry point
// --------------------------------------------------

exports.handler = async function (event) {
    const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
        "Access-Control-Allow-Methods": "POST, OPTIONS"
    };

    if (!ALLOWED_METHODS.includes(event.httpMethod)) {
        return jsonResponse(
            405,
            {
                success: false,
                error: "Method not allowed"
            },
            headers
        );
    }

    if (event.httpMethod === "OPTIONS") {
        return {
            statusCode: 204,
            headers,
            body: ""
        };
    }

    if (!FAL_API_KEY) {
        return jsonResponse(
            500,
            {
                success: false,
                error: "VIDEO_API_KEY is not configured"
            },
            headers
        );
    }

    if (!FAL_API_URL) {
        return jsonResponse(
            500,
            {
                success: false,
                error: "VIDEO_API_URL is not configured"
            },
            headers
        );
    }

    let body;

    try {
        body = parseRequestBody(event);
    } catch (error) {
        return jsonResponse(
            400,
            {
                success: false,
                error: error.message
            },
            headers
        );
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonResponse(
            400,
            {
                success: false,
                error: "Invalid request body"
            },
            headers
        );
    }

    const action = String(body.action || "generate").toLowerCase();
    const sbUrl = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
    const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
    const token = String((event.headers && (event.headers.authorization || event.headers.Authorization)) || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) return jsonResponse(401, { success: false, error: "Войдите в аккаунт" }, headers);
    const userRes = await fetch(`${sbUrl}/auth/v1/user`, { headers: { apikey: sbKey, Authorization: `Bearer ${token}` } });
    if (!userRes.ok) return jsonResponse(401, { success: false, error: "Сессия истекла" }, headers);
    const user = await userRes.json();
    if (action === "generate") {
        const rpcRes = await fetch(`${sbUrl}/rest/v1/rpc/consume_credit`, {
            method: "POST",
            headers: { apikey: sbKey, Authorization: `Bearer ${sbKey}`, "Content-Type": "application/json" },
            body: JSON.stringify({ p_user_id: user.id })
        });
        const left = await rpcRes.json();
        if (!rpcRes.ok || left === null) return jsonResponse(402, { success: false, error: "Недостаточно кредитов" }, headers);
    }

    try {
        if (action === "generate") {
            return await handleGenerate(body, headers);
        }

        if (action === "status") {
            return await handleStatus(body, headers);
        }

        if (action === "cancel") {
            return await handleCancel(body, headers);
        }

        return jsonResponse(
            400,
            {
                success: false,
                error: "Unsupported action. Use generate, status, or cancel."
            },
            headers
        );
    } catch (error) {
        console.error("fal.ai API error:", error.message);

        return jsonResponse(
            error.statusCode || 500,
            {
                success: false,
                error: error.publicMessage || "Video generation request failed"
            },
            headers
        );
    }
};

// --------------------------------------------------
// Generate video
// --------------------------------------------------

async function handleGenerate(body, headers) {
    const prompt = validatePrompt(body.prompt);

    const model = validateModel(body.model);

    const resolution = validateResolution(body.resolution);

    const duration = validateDuration(body.duration);

    const prime = Boolean(body.prime);

    const referenceImage = validateReferenceImage(
        body.reference_image
    );

    const input = {
        prompt: prompt
    };

    // Model-specific input parameters.
    // These are common UI fields, but fal models may use
    // different names and supported values.
    //
    // Adjust these fields to the schema of the selected model.

    if (body.aspect_ratio) {
        input.aspect_ratio = String(body.aspect_ratio);
    }

    if (body.negative_prompt) {
        input.negative_prompt = String(body.negative_prompt);
    }

    if (body.seed !== undefined && body.seed !== null && body.seed !== "") {
        const seed = Number(body.seed);

        if (!Number.isInteger(seed) || seed < 0) {
            throw createError(
                400,
                "Seed must be a non-negative integer"
            );
        }

        input.seed = seed;
    }

    input.duration = duration;

    input.resolution = resolution;

    input.prime = prime;

    if (referenceImage) {
        input.image_url = referenceImage;
    }

    // Some models use image_url, others use image,
    // start_image_url, or reference_image_url.
    // Change the field above to match the model schema.

    const response = await falFetch(
        FAL_API_URL,
        {
            method: "POST",
            body: JSON.stringify(input)
        }
    );

    const data = response.data;

    if (!data || !data.request_id) {
        throw createError(
            502,
            "fal.ai did not return a request ID"
        );
    }

    return jsonResponse(
        200,
        {
            success: true,
            jobId: data.request_id,
            request_id: data.request_id,
            status: data.status || "IN_QUEUE",
            queue_position: data.queue_position ?? null,
            status_url: data.status_url || null,
            response_url: data.response_url || null,
            cancel_url: data.cancel_url || null,
            model: model,
            resolution: resolution,
            duration: duration,
            prime: prime,
            message: "Video generation request submitted"
        },
        headers
    );
}

// --------------------------------------------------
// Check job status and fetch result when completed
// --------------------------------------------------

async function handleStatus(body, headers) {
    const jobId = validateJobId(body.jobId || body.request_id);

    const requestInfo = await getRequestUrls(jobId);

    const statusResponse = await falFetch(
        requestInfo.statusUrl,
        {
            method: "GET"
        }
    );

    const statusData = statusResponse.data;

    const status = String(
        statusData.status || "UNKNOWN"
    ).toUpperCase();

    const result = {
        success: true,
        jobId: jobId,
        request_id: jobId,
        status: status,
        queue_position: statusData.queue_position ?? null,
        logs: statusData.logs || [],
        metrics: statusData.metrics || {},
        error: statusData.error || null,
        error_type: statusData.error_type || null,
        videoUrl: null,
        result: null
    };

    if (status === "COMPLETED") {
        if (statusData.error) {
            result.success = false;
            result.error = statusData.error;
            result.error_type = statusData.error_type || "generation_failed";

            return jsonResponse(
                200,
                result,
                headers
            );
        }

        const resultResponse = await falFetch(
            requestInfo.responseUrl,
            {
                method: "GET"
            }
        );

        const resultData = resultResponse.data;

        result.result = resultData;

        result.videoUrl = extractVideoUrl(resultData);

        result.message = result.videoUrl
            ? "Video generation completed"
            : "Generation completed, but no video URL was found in the model response";
    } else if (status === "IN_QUEUE") {
        result.message = "Video is waiting in the queue";
    } else if (status === "IN_PROGRESS") {
        result.message = "Video is being generated";
    } else {
        result.message = "Current job status: " + status;
    }

    return jsonResponse(
        200,
        result,
        headers
    );
}

// --------------------------------------------------
// Cancel queued or running job
// --------------------------------------------------

async function handleCancel(body, headers) {
    const jobId = validateJobId(body.jobId || body.request_id);

    const requestInfo = await getRequestUrls(jobId);

    const response = await falFetch(
        requestInfo.cancelUrl,
        {
            method: "PUT"
        }
    );

    return jsonResponse(
        200,
        {
            success: true,
            jobId: jobId,
            request_id: jobId,
            status: response.data.status || "CANCELLATION_REQUESTED",
            message: getCancelMessage(response.data.status)
        },
        headers
    );
}

// --------------------------------------------------
// Build queue URLs for status, result, and cancel
// --------------------------------------------------

async function getRequestUrls(jobId) {
    const baseUrl = normalizeFalModelUrl(FAL_API_URL);

    const requestId = encodeURIComponent(jobId);

    return {
        statusUrl: `${baseUrl}/requests/${requestId}/status`,
        responseUrl: `${baseUrl}/requests/${requestId}`,
        cancelUrl: `${baseUrl}/requests/${requestId}/cancel`
    };
}

// --------------------------------------------------
// fal.ai HTTP request helper
// --------------------------------------------------

async function falFetch(url, options) {
    if (!isValidFalUrl(url)) {
        throw createError(
            500,
            "Invalid fal.ai API URL configuration"
        );
    }

    const controller = new AbortController();

    const timeout = setTimeout(
        function () {
            controller.abort();
        },
        REQUEST_TIMEOUT_MS
    );

    let response;

    try {
        response = await fetch(url, {
            method: options.method || "GET",
            headers: {
                "Authorization": "Key " + FAL_API_KEY,
                "Content-Type": "application/json",
                "Accept": "application/json"
            },
            body: options.body,
            signal: controller.signal
        });
    } catch (error) {
        if (error.name === "AbortError") {
            throw createError(
                504,
                "fal.ai request timed out"
            );
        }

        throw createError(
            502,
            "Unable to connect to fal.ai"
        );
    } finally {
        clearTimeout(timeout);
    }

    const responseText = await response.text();

    let data;

    try {
        data = responseText
            ? JSON.parse(responseText)
            : {};
    } catch (error) {
        data = {
            raw_response: responseText
        };
    }

    if (!response.ok) {
        const providerMessage =
            data.detail ||
            data.error ||
            data.message ||
            data.raw_response ||
            "fal.ai returned an error";

        const statusCode = response.status >= 400 && response.status < 600
            ? response.status
            : 502;

        throw createError(
            statusCode,
            String(providerMessage),
            String(providerMessage)
        );
    }

    return {
        response: response,
        data: data
    };
}

// --------------------------------------------------
// Validation
// --------------------------------------------------

function validatePrompt(value) {
    if (typeof value !== "string") {
        throw createError(
            400,
            "Prompt must be a string"
        );
    }

    const prompt = value.trim();

    if (!prompt) {
        throw createError(
            400,
            "Please enter a video description"
        );
    }

    if (prompt.length > MAX_PROMPT_LENGTH) {
        throw createError(
            400,
            `Prompt cannot exceed ${MAX_PROMPT_LENGTH} characters`
        );
    }

    return prompt;
}

function validateModel(value) {
    if (value === undefined || value === null || value === "") {
        return "default";
    }

    if (typeof value !== "string") {
        throw createError(
            400,
            "Model must be a string"
        );
    }

    return value.trim();
}

function validateResolution(value) {
    if (value === undefined || value === null || value === "") {
        return "720p";
    }

    const resolution = String(value).trim().toLowerCase();

    if (!ALLOWED_RESOLUTIONS.includes(resolution)) {
        throw createError(
            400,
            "Unsupported resolution. Allowed values: 480p, 720p, 1080p"
        );
    }

    return resolution;
}

function validateDuration(value) {
    if (value === undefined || value === null || value === "") {
        return 5;
    }

    const duration = Number(value);

    if (!Number.isFinite(duration) || !ALLOWED_DURATIONS.includes(duration)) {
        throw createError(
            400,
            "Unsupported duration. Allowed values: 5, 15, 30, 45 seconds"
        );
    }

    return duration;
}

function validateJobId(value) {
    if (typeof value !== "string" || !value.trim()) {
        throw createError(
            400,
            "jobId is required"
        );
    }

    const jobId = value.trim();

    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(jobId)) {
        throw createError(
            400,
            "Invalid jobId format"
        );
    }

    return jobId;
}

function validateReferenceImage(value) {
    if (value === undefined || value === null || value === "") {
        return null;
    }

    if (typeof value !== "string") {
        throw createError(
            400,
            "Reference image must be a base64 data URL or HTTPS URL"
        );
    }

    const image = value.trim();

    if (/^https:\/\/.+/i.test(image)) {
        return image;
    }

    const match = image.match(
        /^data:image\/(jpeg|jpg|png|webp);base64,([a-zA-Z0-9+/=\r\n]+)$/i
    );

    if (!match) {
        throw createError(
            400,
            "Reference image must be a JPEG, PNG, or WebP data URL"
        );
    }

    const base64Data = match[3].replace(/\s/g, "");

    const approximateSize = Math.ceil(
        base64Data.length * 3 / 4
    );

    if (approximateSize > MAX_REFERENCE_IMAGE_SIZE) {
        throw createError(
            413,
            "Reference image exceeds the maximum allowed size"
        );
    }

    // Many fal models expect a public image URL rather than
    // a base64 data URL. Upload the image to a supported
    // storage service first if the selected model requires it.

    return image;
}

// --------------------------------------------------
// Result extraction
// --------------------------------------------------

function extractVideoUrl(data) {
    if (!data || typeof data !== "object") {
        return null;
    }

    if (typeof data.video_url === "string") {
        return data.video_url;
    }

    if (typeof data.video === "string") {
        return data.video;
    }

    if (
        data.video &&
        typeof data.video === "object" &&
        typeof data.video.url === "string"
    ) {
        return data.video.url;
    }

    if (
        data.output &&
        typeof data.output === "object" &&
        typeof data.output.video_url === "string"
    ) {
        return data.output.video_url;
    }

    if (
        data.output &&
        typeof data.output === "object" &&
        data.output.video &&
        typeof data.output.video.url === "string"
    ) {
        return data.output.video.url;
    }

    if (
        Array.isArray(data.videos) &&
        data.videos.length > 0
    ) {
        const firstVideo = data.videos[0];

        if (typeof firstVideo === "string") {
            return firstVideo;
        }

        if (
            firstVideo &&
            typeof firstVideo.url === "string"
        ) {
            return firstVideo.url;
        }
    }

    return null;
}

// --------------------------------------------------
// URL validation and normalization
// --------------------------------------------------

function normalizeFalModelUrl(value) {
    if (typeof value !== "string" || !value.trim()) {
        throw createError(
            500,
            "VIDEO_API_URL is not configured"
        );
    }

    let url;

    try {
        url = new URL(value.trim());
    } catch (error) {
        throw createError(
            500,
            "VIDEO_API_URL is not a valid URL"
        );
    }

    if (url.protocol !== "https:") {
        throw createError(
            500,
            "VIDEO_API_URL must use HTTPS"
        );
    }

    if (url.hostname !== "queue.fal.run") {
        throw createError(
            500,
            "VIDEO_API_URL must point to queue.fal.run"
        );
    }

    const path = url.pathname.replace(/\/+$/, "");

    if (!path || path === "/") {
        throw createError(
            500,
            "VIDEO_API_URL must include a fal.ai model endpoint"
        );
    }

    return "https://queue.fal.run" + path;
}

function isValidFalUrl(value) {
    try {
        const url = new URL(value);

        return (
            url.protocol === "https:" &&
            url.hostname === "queue.fal.run"
        );
    } catch (error) {
        return false;
    }
}

// --------------------------------------------------
// Request body parsing
// --------------------------------------------------

function parseRequestBody(event) {
    if (!event.body) {
        return {};
    }

    let rawBody = event.body;

    if (event.isBase64Encoded) {
        rawBody = Buffer.from(
            rawBody,
            "base64"
        ).toString("utf8");
    }

    try {
        return JSON.parse(rawBody);
    } catch (error) {
        throw new Error(
            "Request body must be valid JSON"
        );
    }
}

// --------------------------------------------------
// Cancel status messages
// --------------------------------------------------

function getCancelMessage(status) {
    if (status === "OK") {
        return "Job removed from queue";
    }

    if (status === "CANCELLATION_REQUESTED") {
        return "Cancellation requested";
    }

    if (status === "ALREADY_COMPLETED") {
        return "Job has already completed";
    }

    if (status === "NOT_FOUND") {
        return "Job was not found";
    }

    return "Cancellation request processed";
}

// --------------------------------------------------
// Error helper
// --------------------------------------------------

function createError(statusCode, message, publicMessage) {
    const error = new Error(message);

    error.statusCode = statusCode;

    error.publicMessage = publicMessage || message;

    return error;
}

// --------------------------------------------------
// JSON response helper
// --------------------------------------------------

function jsonResponse(statusCode, data, headers) {
    return {
        statusCode: statusCode,
        headers: headers,
        body: JSON.stringify(data)
    };
}
