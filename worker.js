/**
 * Cloudflare Worker — 대시보드에 코드 붙여넣기 배포용 (import 없음)
 *
 * 역할:
 *   STL 업로드·목록·삭제·공개 조회
 *     비공개 저장소 GITHUB_STL_REPO 의 models/<id>.stl, models/meta.json (version 2)
 *   포트폴리오
 *     GET/PUT /portfolio, POST/DELETE /portfolio-image
 * 관리 UI는 GitHub Pages의 admin/index.html 에서 이 Worker를 호출합니다.
 * 공개 뷰어는 Pages(index.html). Worker 루트(/)는 Pages로 리다이렉트.
 *
 * Secrets / Vars: GITHUB_TOKEN, GITHUB_USERNAME, GITHUB_REPO,
 *          GITHUB_STL_REPO, GITHUB_PORTFOLIO_REPO, ADMIN_PASSWORD
 */

const GITHUB_API = "https://api.github.com";
const DEFAULT_BRANCH = "main";
const VIEWER_BASE = "https://shinhp3.github.io/eoulrimstudio-models";
const STL_META_REL = "models/meta.json";
const MODEL_ID_RE = /^[A-Za-z0-9]{10}$/;
const MODEL_ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const PORTFOLIO_FILE = "portfolio.json";
const STL_VIEWER_ORIGIN = "https://shinhp3.github.io";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS, DELETE",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Password",
    "Access-Control-Expose-Headers": "X-GitHub-Content-Sha, X-Model-Name",
  };
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(),
    },
  });
}

function gitContentsPath(relPath) {
  return relPath
    .split("/")
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join("/");
}

function githubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + token,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "eoulrimstudio-models-worker",
  };
}

async function githubJson(method, url, token, bodyObj) {
  const opts = {
    method,
    headers: {
      ...githubHeaders(token),
      ...(bodyObj !== undefined ? { "Content-Type": "application/json" } : {}),
    },
  };
  if (bodyObj !== undefined) opts.body = JSON.stringify(bodyObj);

  const res = await fetch(url, opts);
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text };
  }
  const err = new Error((data && data.message) || res.statusText || "HTTP " + res.status);
  err.status = res.status;
  err.data = data;
  if (!res.ok) throw err;
  return data;
}

async function timingSafeEqualUtf8(aStr, bStr) {
  const enc = new TextEncoder();
  const a = enc.encode(aStr);
  const b = enc.encode(bStr);
  try {
    if (a.byteLength !== b.byteLength) return false;
    return await crypto.subtle.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function handleAuthStatus(env) {
  const secret = env.ADMIN_PASSWORD != null ? String(env.ADMIN_PASSWORD) : "";
  const passwordRequired = secret.trim().length > 0;
  return jsonResponse({ passwordRequired });
}

async function handleAuthVerify(request, env) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const pw = typeof body.password === "string" ? body.password : "";
  const secret = env.ADMIN_PASSWORD != null ? String(env.ADMIN_PASSWORD) : "";
  if (!secret.trim()) {
    return jsonResponse({ ok: true, configured: false });
  }
  const ok = await timingSafeEqualUtf8(pw, secret);
  return jsonResponse({ ok, configured: true });
}

async function isAuthorized(request, env) {
  const secret = env.ADMIN_PASSWORD != null ? String(env.ADMIN_PASSWORD) : "";
  if (!secret.trim()) return false;
  const given = request.headers.get("X-Admin-Password");
  if (given == null) return false;
  return timingSafeEqualUtf8(given, secret);
}

function unauthorized() {
  return jsonResponse({ success: false, error: "unauthorized" }, 401);
}

function requireEnvPortfolio(env) {
  const token = env.GITHUB_TOKEN;
  const username = env.GITHUB_USERNAME;
  const repo =
    env.GITHUB_PORTFOLIO_REPO != null && String(env.GITHUB_PORTFOLIO_REPO).trim()
      ? String(env.GITHUB_PORTFOLIO_REPO).trim()
      : env.GITHUB_REPO;
  if (!token || !username || !repo) {
    const e = new Error(
      "포트폴리오: GITHUB_TOKEN, GITHUB_USERNAME, GITHUB_PORTFOLIO_REPO(또는 GITHUB_REPO)가 필요합니다."
    );
    e.status = 500;
    throw e;
  }
  return { token, username, repo };
}

function requireStlEnv(env) {
  const token = env.GITHUB_TOKEN;
  const username = env.GITHUB_USERNAME;
  const repo = env.GITHUB_STL_REPO != null ? String(env.GITHUB_STL_REPO).trim() : "";
  if (!token || !username || !repo) {
    const e = new Error("서버 설정(GITHUB_TOKEN, GITHUB_USERNAME, GITHUB_STL_REPO)이 비어 있습니다.");
    e.status = 500;
    throw e;
  }
  return { token, username, repo };
}

function recordsUtf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function decodeGithubBase64Utf8(content) {
  const bin = atob(String(content).replace(/\s/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

function viewerUrlForId(id) {
  return VIEWER_BASE.replace(/\/$/, "") + "/?m=" + id;
}

function randomModelId() {
  const alphabet = MODEL_ID_ALPHABET;
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  const chars = [];
  while (chars.length < 10) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length && chars.length < 10; i++) {
      if (bytes[i] < limit) chars.push(alphabet[bytes[i] % alphabet.length]);
    }
  }
  return chars.join("");
}

function isOriginalStlName(name) {
  return typeof name === "string" && name.length > 4 && name.toLowerCase().endsWith(".stl");
}

async function fetchStlMeta(token, username, repo) {
  const apiPath =
    GITHUB_API +
    "/repos/" +
    username +
    "/" +
    repo +
    "/contents/" +
    gitContentsPath(STL_META_REL) +
    "?ref=" +
    encodeURIComponent(DEFAULT_BRANCH);
  try {
    const data = await githubJson("GET", apiPath, token);
    const sha = typeof data.sha === "string" ? data.sha : undefined;
    if (!data.content || data.encoding !== "base64") {
      return { items: {}, sha };
    }
    let parsed;
    try {
      parsed = JSON.parse(decodeGithubBase64Utf8(data.content));
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.version !== 2 || !parsed.items || typeof parsed.items !== "object" || Array.isArray(parsed.items)) {
      const e = new Error("models/meta.json 형식이 올바르지 않습니다.");
      e.status = 500;
      throw e;
    }
    const items = {};
    for (const [id, item] of Object.entries(parsed.items)) {
      if (!MODEL_ID_RE.test(id) || !item || typeof item !== "object") continue;
      if (typeof item.name !== "string" || typeof item.uploadedAt !== "string") continue;
      items[id] = { name: item.name, uploadedAt: item.uploadedAt };
    }
    return { items, sha };
  } catch (e) {
    if (e.status === 404) return { items: {}, sha: undefined };
    throw e;
  }
}

async function saveStlMeta(token, username, repo, items, sha) {
  const apiPath =
    GITHUB_API + "/repos/" + username + "/" + repo + "/contents/" + gitContentsPath(STL_META_REL);
  const payload = JSON.stringify({ version: 2, items }, null, 2);
  const putBody = {
    message: "Update models/meta.json",
    content: recordsUtf8ToBase64(payload),
    branch: DEFAULT_BRANCH,
  };
  if (sha) putBody.sha = sha;
  await githubJson("PUT", apiPath, token, putBody);
}

function stlFileApi(username, repo, id) {
  return (
    GITHUB_API +
    "/repos/" +
    username +
    "/" +
    repo +
    "/contents/" +
    gitContentsPath("models/" + id + ".stl")
  );
}

async function handleUpload(request, env) {
  try {
    const { token, username, repo } = requireStlEnv(env);
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: "JSON 본문을 읽을 수 없습니다." }, 400);
    }

    const rawName = body.filename ?? body.name;
    const b64 = body.content ?? body.base64 ?? body.data ?? body.file;
    if (typeof rawName !== "string" || typeof b64 !== "string") {
      return jsonResponse(
        { success: false, error: "filename 과 base64 content 필드가 필요합니다." },
        400
      );
    }

    const name = rawName.trim();
    if (!isOriginalStlName(name)) {
      return jsonResponse({ success: false, error: ".stl 파일만 업로드할 수 있습니다." }, 400);
    }

    const trimmed = b64.replace(/\s/g, "");
    if (!trimmed.length) {
      return jsonResponse({ success: false, error: "파일 내용이 비어 있습니다." }, 400);
    }

    const meta = await fetchStlMeta(token, username, repo);
    let id = "";
    for (let attempt = 0; attempt < 8 && !id; attempt++) {
      const candidate = randomModelId();
      if (!meta.items[candidate]) id = candidate;
    }
    if (!id) {
      return jsonResponse({ success: false, error: "모델 ID를 만들지 못했습니다." }, 500);
    }

    const uploadedAt = new Date().toISOString();
    const apiPath = stlFileApi(username, repo, id);
    await githubJson("PUT", apiPath, token, {
      message: "Upload STL: " + id,
      content: trimmed,
      branch: DEFAULT_BRANCH,
    });

    meta.items[id] = { name, uploadedAt };
    try {
      await saveStlMeta(token, username, repo, meta.items, meta.sha);
    } catch (metaErr) {
      try {
        const existing = await githubJson(
          "GET",
          apiPath + "?ref=" + encodeURIComponent(DEFAULT_BRANCH),
          token
        );
        if (existing && existing.sha) {
          await githubJson("DELETE", apiPath, token, {
            message: "Rollback STL: " + id,
            sha: existing.sha,
            branch: DEFAULT_BRANCH,
          });
        }
      } catch {
        /* 메타 저장 실패 후 파일 정리에 실패할 수 있음 */
      }
      throw metaErr;
    }

    return jsonResponse({
      success: true,
      id,
      name,
      url: viewerUrlForId(id),
      uploadedAt,
    });
  } catch (e) {
    const msg = e.message || String(e);
    const status = e.status >= 400 && e.status < 600 ? e.status : 500;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

async function handleList(env) {
  try {
    const { token, username, repo } = requireStlEnv(env);
    const meta = await fetchStlMeta(token, username, repo);
    const files = Object.entries(meta.items)
      .map(([id, item]) => ({
        id,
        name: item.name,
        url: viewerUrlForId(id),
        uploadedAt: item.uploadedAt,
      }))
      .sort((a, b) => String(b.uploadedAt).localeCompare(String(a.uploadedAt)));
    return jsonResponse({ files });
  } catch (e) {
    const msg = e.message || String(e);
    const status = e.status >= 400 && e.status < 600 ? e.status : 500;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

async function handleDelete(request, env) {
  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: "JSON 본문을 읽을 수 없습니다." }, 400);
    }
    const id = body && body.id;
    if (typeof id !== "string" || !MODEL_ID_RE.test(id)) {
      return jsonResponse({ success: false, error: "id 형식이 올바르지 않습니다." }, 400);
    }

    const { token, username, repo } = requireStlEnv(env);
    const meta = await fetchStlMeta(token, username, repo);
    if (!meta.items[id]) {
      return jsonResponse({ success: false, error: "파일을 찾을 수 없습니다." }, 404);
    }

    const apiPath = stlFileApi(username, repo, id);
    try {
      const existing = await githubJson(
        "GET",
        apiPath + "?ref=" + encodeURIComponent(DEFAULT_BRANCH),
        token
      );
      if (!existing || !existing.sha) {
        return jsonResponse({ success: false, error: "GitHub 응답에 sha가 없습니다." }, 502);
      }
      await githubJson("DELETE", apiPath, token, {
        message: "Delete STL: " + id,
        sha: existing.sha,
        branch: DEFAULT_BRANCH,
      });
    } catch (e) {
      if (e.status !== 404) throw e;
    }

    delete meta.items[id];
    await saveStlMeta(token, username, repo, meta.items, meta.sha);
    return jsonResponse({ success: true });
  } catch (e) {
    const msg = e.message || String(e);
    const status = e.status >= 400 && e.status < 600 ? e.status : 500;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

function stlMiss() {
  return new Response(null, {
    status: 404,
    headers: {
      "Access-Control-Allow-Origin": STL_VIEWER_ORIGIN,
      "Access-Control-Expose-Headers": "X-Model-Name",
    },
  });
}

async function handleGetStl(id, env) {
  if (!MODEL_ID_RE.test(id)) return stlMiss();
  try {
    const { token, username, repo } = requireStlEnv(env);
    const meta = await fetchStlMeta(token, username, repo);
    const item = meta.items[id];
    if (!item) return stlMiss();

    const apiPath = stlFileApi(username, repo, id) + "?ref=" + encodeURIComponent(DEFAULT_BRANCH);
    const res = await fetch(apiPath, {
      headers: {
        Accept: "application/vnd.github.raw+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "eoulrimstudio-models-worker",
      },
    });
    if (!res.ok) return stlMiss();

    const headers = {
      "Content-Type": "application/octet-stream",
      "X-Model-Name": encodeURIComponent(item.name),
      "Cache-Control": "private, max-age=300",
      "Access-Control-Allow-Origin": STL_VIEWER_ORIGIN,
      "Access-Control-Expose-Headers": "X-Model-Name",
    };
    const contentLength = res.headers.get("Content-Length");
    if (contentLength) headers["Content-Length"] = contentLength;

    return new Response(res.body, {
      status: 200,
      headers,
    });
  } catch {
    return stlMiss();
  }
}

async function handleGetPortfolio(env) {
  try {
    const { token, username, repo } = requireEnvPortfolio(env);
    const apiPath =
      GITHUB_API +
      "/repos/" +
      username +
      "/" +
      repo +
      "/contents/" +
      gitContentsPath(PORTFOLIO_FILE) +
      "?ref=" +
      encodeURIComponent(DEFAULT_BRANCH);
    let data;
    try {
      data = await githubJson("GET", apiPath, token);
    } catch (e) {
      if (e.status === 404) {
        return new Response(JSON.stringify({ items: [] }), {
          headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() },
        });
      }
      throw e;
    }
    if (!data.content || data.encoding !== "base64") {
      return jsonResponse({ success: false, error: "GitHub 응답 형식이 올바르지 않습니다." }, 502);
    }
    const bin = atob(String(data.content).replace(/\s/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const text = new TextDecoder("utf-8").decode(bytes);
    const sha = typeof data.sha === "string" ? data.sha : "";
    const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", ...corsHeaders() });
    headers.set("Access-Control-Expose-Headers", "X-GitHub-Content-Sha");
    if (sha) headers.set("X-GitHub-Content-Sha", sha);
    return new Response(text, { headers });
  } catch (e) {
    const msg = e.message || String(e);
    const status = typeof e.status === "number" && e.status >= 400 && e.status < 600 ? e.status : 500;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

async function handlePutPortfolio(request, env) {
  try {
    const { token, username, repo } = requireEnvPortfolio(env);
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: "JSON 본문을 읽을 수 없습니다." }, 400);
    }
    if (!Array.isArray(body.items)) {
      return jsonResponse({ success: false, error: "items 배열이 필요합니다." }, 400);
    }
    const payload = JSON.stringify({ items: body.items }, null, 2);
    const content = recordsUtf8ToBase64(payload);
    const apiPath =
      GITHUB_API + "/repos/" + username + "/" + repo + "/contents/" + gitContentsPath(PORTFOLIO_FILE);
    const putBody = { message: "Update portfolio.json", content, branch: DEFAULT_BRANCH };
    if (typeof body.sha === "string" && body.sha.length > 0) putBody.sha = body.sha;
    const result = await githubJson("PUT", apiPath, token, putBody);
    const newSha =
      result && result.content && typeof result.content.sha === "string" ? result.content.sha : "";
    const headers = new Headers({
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(),
    });
    headers.set("Access-Control-Expose-Headers", "X-GitHub-Content-Sha");
    if (newSha) headers.set("X-GitHub-Content-Sha", newSha);
    return new Response(JSON.stringify({ success: true, sha: newSha }), { headers });
  } catch (e) {
    const msg = e.message || String(e);
    let status = 500;
    if (typeof e.status === "number" && e.status >= 400 && e.status < 600) status = e.status;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

async function gitCommitMultipleFiles(token, username, repo, files, message) {
  const refName = "heads/" + DEFAULT_BRANCH;
  const getRefUrl =
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/ref/" + refName;
  const updateRefUrl =
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/refs/" + refName;

  const ref = await githubJson("GET", getRefUrl, token);
  const parentSha = ref.object.sha;

  const commitObj = await githubJson(
    "GET",
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/commits/" + parentSha,
    token
  );
  const baseTreeSha = commitObj.tree.sha;

  const treeItems = [];
  for (const file of files) {
    const blob = await githubJson(
      "POST",
      GITHUB_API + "/repos/" + username + "/" + repo + "/git/blobs",
      token,
      { content: file.content, encoding: "base64" }
    );
    treeItems.push({
      path: file.relPath,
      mode: "100644",
      type: "blob",
      sha: blob.sha,
    });
  }

  const tree = await githubJson(
    "POST",
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/trees",
    token,
    { base_tree: baseTreeSha, tree: treeItems }
  );

  const newCommit = await githubJson(
    "POST",
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/commits",
    token,
    { message, tree: tree.sha, parents: [parentSha] }
  );

  await githubJson("PATCH", updateRefUrl, token, { sha: newCommit.sha });
}

async function gitCommitDeleteFiles(token, username, repo, relPaths, message) {
  const refName = "heads/" + DEFAULT_BRANCH;
  const getRefUrl =
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/ref/" + refName;
  const updateRefUrl =
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/refs/" + refName;

  const ref = await githubJson("GET", getRefUrl, token);
  const parentSha = ref.object.sha;

  const commitObj = await githubJson(
    "GET",
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/commits/" + parentSha,
    token
  );
  const baseTreeSha = commitObj.tree.sha;

  const treeItems = relPaths.map((relPath) => ({
    path: relPath,
    mode: "100644",
    type: "blob",
    sha: null,
  }));

  const tree = await githubJson(
    "POST",
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/trees",
    token,
    { base_tree: baseTreeSha, tree: treeItems }
  );

  const newCommit = await githubJson(
    "POST",
    GITHUB_API + "/repos/" + username + "/" + repo + "/git/commits",
    token,
    { message, tree: tree.sha, parents: [parentSha] }
  );

  await githubJson("PATCH", updateRefUrl, token, { sha: newCommit.sha });
}

function isValidPortfolioImagePath(relPath) {
  return typeof relPath === "string" && relPath.startsWith("assets/picture/pj_");
}

function safePortfolioImagePath(projectId, filename) {
  const idPart = String(projectId).replace(/[^a-zA-Z0-9_-]/g, "");
  const namePart = String(filename).replace(/[^a-zA-Z0-9._-]/g, "");
  if (!idPart || !namePart) return null;
  return `assets/picture/pj_${idPart}/${namePart}`;
}

async function handlePortfolioImageUpload(request, env) {
  try {
    const { token, username, repo } = requireEnvPortfolio(env);
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: "JSON 본문을 읽을 수 없습니다." }, 400);
    }

    if (Array.isArray(body.files) && body.files.length > 0) {
      const entries = [];
      const paths = [];
      for (const item of body.files) {
        const { projectId, filename, content } = item || {};
        if (!projectId || !filename || typeof content !== "string") {
          return jsonResponse(
            { success: false, error: "files[] 항목마다 projectId, filename, content(base64)가 필요합니다." },
            400
          );
        }
        const relPath = safePortfolioImagePath(projectId, filename);
        if (!relPath) {
          return jsonResponse({ success: false, error: "허용되지 않는 경로입니다: " + filename }, 400);
        }
        const trimmed = content.replace(/\s/g, "");
        if (!trimmed.length) {
          return jsonResponse({ success: false, error: "파일 내용이 비어 있습니다: " + filename }, 400);
        }
        entries.push({ relPath, content: trimmed });
        paths.push(relPath);
      }

      const label =
        paths.length === 1
          ? paths[0]
          : paths.length + " portfolio images";
      await gitCommitMultipleFiles(
        token,
        username,
        repo,
        entries,
        "Upload portfolio images (batch): " + label
      );
      return jsonResponse({ success: true, paths });
    }

    const { projectId, filename, content } = body;
    if (!projectId || !filename || typeof content !== "string") {
      return jsonResponse(
        { success: false, error: "projectId, filename, content(base64) 또는 files[] 배열이 필요합니다." },
        400
      );
    }
    const relPath = safePortfolioImagePath(projectId, filename);
    if (!relPath) return jsonResponse({ success: false, error: "허용되지 않는 경로입니다." }, 400);
    const trimmed = content.replace(/\s/g, "");
    if (!trimmed.length) {
      return jsonResponse({ success: false, error: "파일 내용이 비어 있습니다." }, 400);
    }
    const apiPath =
      GITHUB_API + "/repos/" + username + "/" + repo + "/contents/" + gitContentsPath(relPath);
    let sha;
    try {
      const existing = await githubJson(
        "GET",
        apiPath + "?ref=" + encodeURIComponent(DEFAULT_BRANCH),
        token
      );
      if (existing && existing.sha) sha = existing.sha;
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    const putBody = {
      message: "Upload portfolio image: " + relPath,
      content: trimmed,
      branch: DEFAULT_BRANCH,
    };
    if (sha) putBody.sha = sha;
    await githubJson("PUT", apiPath, token, putBody);
    return jsonResponse({ success: true, path: relPath });
  } catch (e) {
    const msg = e.message || String(e);
    const status = typeof e.status === "number" && e.status >= 400 && e.status < 600 ? e.status : 500;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

async function handlePortfolioImageDelete(request, env) {
  try {
    const { token, username, repo } = requireEnvPortfolio(env);
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ success: false, error: "JSON 본문을 읽을 수 없습니다." }, 400);
    }

    if (Array.isArray(body.paths) && body.paths.length > 0) {
      const relPaths = body.paths.filter(isValidPortfolioImagePath);
      if (relPaths.length !== body.paths.length) {
        return jsonResponse({ success: false, error: "잘못된 경로가 포함되어 있습니다." }, 400);
      }
      const label =
        relPaths.length === 1 ? relPaths[0] : relPaths.length + " portfolio images";
      await gitCommitDeleteFiles(
        token,
        username,
        repo,
        relPaths,
        "Delete portfolio images (batch): " + label
      );
      return jsonResponse({ success: true, paths: relPaths });
    }

    const relPath = body.path;
    if (!isValidPortfolioImagePath(relPath)) {
      return jsonResponse({ success: false, error: "잘못된 경로입니다." }, 400);
    }
    const apiPath = GITHUB_API + "/repos/" + username + "/" + repo + "/contents/" + gitContentsPath(relPath);
    let existing;
    try {
      existing = await githubJson("GET", apiPath + "?ref=" + encodeURIComponent(DEFAULT_BRANCH), token);
    } catch (e) {
      if (e.status === 404) return jsonResponse({ success: false, error: "파일을 찾을 수 없습니다." }, 404);
      throw e;
    }
    await githubJson("DELETE", apiPath, token, {
      message: "Delete portfolio image: " + relPath,
      sha: existing.sha,
      branch: DEFAULT_BRANCH,
    });
    return jsonResponse({ success: true });
  } catch (e) {
    const msg = e.message || String(e);
    const status = typeof e.status === "number" && e.status >= 400 && e.status < 600 ? e.status : 500;
    return jsonResponse({ success: false, error: msg }, status);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const path = url.pathname;
    const stlMatch = path.match(/^\/stl\/([^/]+)$/);

    try {
      if (path === "/auth/status" && request.method === "GET") return handleAuthStatus(env);
      if (path === "/auth/verify" && request.method === "POST") return handleAuthVerify(request, env);

      if (path === "/portfolio" && request.method === "GET") return handleGetPortfolio(env);
      if (path === "/portfolio" && request.method === "PUT") {
        if (!(await isAuthorized(request, env))) return unauthorized();
        return handlePutPortfolio(request, env);
      }
      if (path === "/portfolio-image" && (request.method === "POST" || request.method === "DELETE")) {
        if (!(await isAuthorized(request, env))) return unauthorized();
        if (request.method === "POST") return handlePortfolioImageUpload(request, env);
        return handlePortfolioImageDelete(request, env);
      }

      if (path === "/upload" && request.method === "POST") {
        if (!(await isAuthorized(request, env))) return unauthorized();
        return handleUpload(request, env);
      }
      if (path === "/list" && request.method === "GET") {
        if (!(await isAuthorized(request, env))) return unauthorized();
        return handleList(env);
      }
      if (path === "/delete" && request.method === "DELETE") {
        if (!(await isAuthorized(request, env))) return unauthorized();
        return handleDelete(request, env);
      }

      if (stlMatch && request.method === "GET") {
        return handleGetStl(decodeURIComponent(stlMatch[1]), env);
      }

      if (request.method === "GET") {
        if (path === "/admin" || path === "/admin/index.html") {
          return Response.redirect("https://shinhp3.github.io/eoulrimstudio-models/admin/", 302);
        }
        const pagesRoot = new URL("https://shinhp3.github.io/eoulrimstudio-models/");
        pagesRoot.search = url.search;
        pagesRoot.hash = url.hash;
        return Response.redirect(pagesRoot.toString(), 302);
      }

      return jsonResponse({ success: false, error: "Method not allowed" }, 405);
    } catch (e) {
      const msg = e.message || String(e);
      const status = typeof e.status === "number" && e.status >= 400 && e.status < 600 ? e.status : 500;
      return jsonResponse({ success: false, error: msg }, status);
    }
  },
};
