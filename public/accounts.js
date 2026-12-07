"use strict";

/**
 * Multi-provider account document contract for 网关签到.
 *
 * Browser storage key: gateway-checkin.accounts.v2 -> {"version":2,"accounts":[...]}
 * Portable export adds "format":"gateway-checkin-accounts" with the same version.
 * Legacy key chatflows-checkin.accounts.v1 is read only when v2 is absent, is
 * validated in full before a single atomic v2 write and is never modified.
 *
 * Account shape:
 *   chatflows -> {provider,site,id,name,email,token,refresh_token?}
 *   newapi    -> {provider,site,id,name,email,username,password}
 *
 * Identity is JSON.stringify([provider, normalizedSite, id]).
 * No DOM or network side effects. Exposed as globalThis.GatewayAccounts and
 * through CommonJS exports.
 */
(function exposeGatewayAccounts(root, factory) {
  const api = factory();
  root.GatewayAccounts = api;
  if (typeof module === "object" && module && module.exports) module.exports = api;
})(globalThis, function createGatewayAccounts() {
  const STORAGE_KEY = "gateway-checkin.accounts.v2";
  const LEGACY_STORAGE_KEY = "chatflows-checkin.accounts.v1";
  const EXPORT_FORMAT = "gateway-checkin-accounts";
  const DOCUMENT_VERSION = 2;
  const LEGACY_VERSION = 1;
  const CHATFLOWS_SITE = "https://ai.chatflowsai.com";
  const MAX_ACCOUNTS = 1000;
  const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
  const MAX_NAME = 60;
  const MAX_EMAIL = 254;
  const MAX_SECRET = 8192;
  const MAX_HOSTNAME = 253;
  const SECRET_PATTERN = /^[A-Za-z0-9._~-]{1,8192}$/;
  const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/;
  const IPV6_PATTERN = /^\[[0-9A-Fa-f:.]+\]$/;

  function fail(message) {
    throw new TypeError(message);
  }

  /** ASCII space, DEL and every C0/C1 control character. */
  function hasControlOrSpace(value) {
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index);
      // Controls plus every Unicode space separator (NBSP, ideographic space, ...).
      if (code <= 0x20 || code === 0x7f || code === 0xa0 || code === 0x3000) return true;
    }
    return false;
  }

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function hasOwn(value, name) {
    return Object.prototype.hasOwnProperty.call(value, name);
  }

  // ---------------------------------------------------------------------------
  // Site normalization
  // ---------------------------------------------------------------------------

  function normalizeSite(value) {
    // Contract: a full URL with an explicit scheme is required; nothing is
    // auto-prefixed, so the browser and the backend see the same site string.
    if (typeof value !== "string") fail("站点地址必须是字符串。");
    const source = value.trim();
    if (!source) fail("站点地址不能为空。");
    if (hasControlOrSpace(source) || source.includes("\\")) {
      // Never silently percent-encode: a pasted space usually means a wrong URL.
      fail("站点地址包含空白或非法字符。");
    }
    if (source.includes("?") || source.includes("#")) fail("站点地址不能包含查询参数或片段。");
    if (source.includes("@")) fail("站点地址不能包含内嵌凭据。");
    if (!hasScheme(source)) fail("站点地址必须以 https:// 开头。");

    let url;
    try {
      url = new URL(source);
    } catch {
      fail("站点地址格式不正确。");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") fail("站点地址必须使用 HTTPS。");
    if (url.username || url.password) fail("站点地址不能包含内嵌凭据。");
    if (url.search || url.hash) fail("站点地址不能包含查询参数或片段。");

    const hostname = url.hostname.toLowerCase();
    if (!hostname) fail("站点地址缺少主机名。");
    if (url.protocol === "http:" && !isLoopback(hostname)) {
      fail("只有本机回环地址（localhost / 127.0.0.1 / [::1]）允许使用 HTTP。");
    }
    if (!isValidHostname(hostname)) fail("站点地址的主机名不合法。");

    // Strip trailing slashes first, then one trailing /api, then slashes again,
    // so https://host/api/ and https://host/api both normalize to https://host.
    let pathname = (url.pathname || "/").replace(/\/+$/, "");
    if (/\/api$/i.test(pathname)) pathname = pathname.slice(0, -4).replace(/\/+$/, "");
    return `${url.protocol}//${url.host.toLowerCase()}${pathname}`;
  }

  function hasScheme(value) {
    return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value);
  }

  function isLoopback(hostname) {
    // Only the IPv4 loopback block 127.0.0.0/8, IPv6 ::1 and the localhost name.
    if (hostname === "localhost" || hostname === "[::1]") return true;
    if (!IPV4_PATTERN.test(hostname)) return false;
    const parts = hostname.split(".");
    if (!parts.every((part) => Number(part) <= 255)) return false;
    return parts[0] === "127";
  }

  function isValidHostname(hostname) {
    if (IPV6_PATTERN.test(hostname)) return true;
    if (IPV4_PATTERN.test(hostname)) {
      return hostname.split(".").every((part) => Number(part) <= 255);
    }
    if (hostname.length > MAX_HOSTNAME) return false;
    return hostname.split(".").every((label) => label.length > 0 && label.length <= 63
      && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
  }

  function isChatflowsSite(site) {
    // The fixed service site only. Any subpath would be a different deployment.
    return site === CHATFLOWS_SITE;
  }

  function normalizeProviderSite(provider, value) {
    const site = normalizeSite(value);
    // The fixed service site applies to its own provider only; the provider is
    // part of the identity, so New API may use any URL the contract accepts.
    if (provider === "chatflows" && !isChatflowsSite(site)) {
      fail("该服务账号只能使用固定站点 https://ai.chatflowsai.com。");
    }
    return site;
  }

  // ---------------------------------------------------------------------------
  // Validation
  // ---------------------------------------------------------------------------

  function validateId(value) {
    // Verified positive integer STRING, exactly the established browser format.
    // The value is never converted through Number, so 20-digit IDs never round.
    if (typeof value !== "string" || !ID_PATTERN.test(value)) {
      fail("账号 ID 必须是已验证的正整数。");
    }
    return value;
  }

  function validateText(value, label) {
    if (typeof value !== "string") fail(`${label}必须是字符串。`);
    if (value.length > MAX_NAME) fail(`${label}不能超过 ${MAX_NAME} 个字符。`);
    return value;
  }

  function validateEmail(value) {
    if (typeof value !== "string") fail("账号邮箱必须是字符串。");
    if (value.length > MAX_EMAIL) fail(`账号邮箱不能超过 ${MAX_EMAIL} 个字符。`);
    return value;
  }

  function validateSecret(value, label) {
    if (typeof value !== "string" || !SECRET_PATTERN.test(value)) {
      fail(`${label}格式不正确：只允许字母、数字和 . _ ~ - ，长度 1-${MAX_SECRET}。`);
    }
    return value;
  }

  function validatePassword(value, label) {
    // Contract: nonempty string, at most 8192 characters. Nothing else.
    if (typeof value !== "string" || value.length < 1 || value.length > MAX_SECRET) {
      fail(`${label}必须是长度 1-${MAX_SECRET} 的非空字符串。`);
    }
    return value;
  }

  /**
   * Return a new object containing only the accepted fields of one account.
   * Unrelated keys (session state, challenge material, display cache) are dropped.
   */
  function validateAccount(account) {
    if (!isRecord(account)) fail("账号必须是对象。");
    if (account.provider !== "chatflows" && account.provider !== "newapi") {
      fail("账号提供方不受支持，仅支持 chatflows 与 newapi。");
    }
    const provider = account.provider;
    const site = normalizeProviderSite(provider, account.site);
    const accepted = {
      provider,
      site,
      id: validateId(account.id),
      name: validateText(account.name, "账号备注"),
      email: validateEmail(account.email),
    };
    if (provider === "chatflows") {
      accepted.token = validateSecret(account.token, "访问令牌");
      // Optional, but when the key is present its value must be a valid token.
      if (hasOwn(account, "refresh_token")) {
        accepted.refresh_token = validateSecret(account.refresh_token, "刷新令牌");
      }
    } else {
      accepted.username = validatePassword(account.username, "账号用户名");
      accepted.password = validatePassword(account.password, "账号密码");
    }
    return accepted;
  }

  function combineKey(provider, site, id) {
    return JSON.stringify([provider, site, id]);
  }

  /**
   * Identity key of an account, provider + normalized site + verified ID.
   * Accepts either a full account or its three identity parts.
   */
  function key(account, site, id) {
    if (typeof account === "string") {
      if (account !== "chatflows" && account !== "newapi") fail("账号提供方不受支持。");
      return combineKey(account, normalizeProviderSite(account, site), validateId(id));
    }
    if (!isRecord(account)) fail("账号对象无效，无法计算身份标识。");
    if (account.provider !== "chatflows" && account.provider !== "newapi") {
      fail("账号提供方不受支持。");
    }
    return combineKey(
      account.provider,
      normalizeProviderSite(account.provider, account.site),
      validateId(account.id),
    );
  }

  /** Human readable prefix for messages raised by a single record. */
  function describeIndex(label, index) {
    return `${label}第 ${index + 1} 个账号`;
  }

  function assertUniqueMigrated(accounts, label) {
    const seen = new Set();
    for (const account of accounts) {
      if (seen.has(account.id)) fail(`${label}包含重复的账号 ID：${account.id}，未被修改。`);
      seen.add(account.id);
    }
  }

  function validateAccounts(accounts, label) {
    if (!Array.isArray(accounts)) fail(`${label}必须是数组。`);
    if (accounts.length > MAX_ACCOUNTS) fail(`${label}不能超过 ${MAX_ACCOUNTS} 个账号。`);
    const validated = accounts.map((account, index) => {
      try {
        return validateAccount(account);
      } catch (error) {
        fail(`${describeIndex(label, index)}无效：${error.message}`);
      }
      return null;
    });
    assertUnique(validated, label);
    return validated;
  }

  function assertUnique(accounts, label) {
    const identities = new Set();
    for (const account of accounts) {
      const identity = key(account);
      if (identities.has(identity)) fail(`${label}包含重复的账号身份（提供方 + 站点 + ID）。`);
      identities.add(identity);
    }
  }

  // ---------------------------------------------------------------------------
  // Storage
  // ---------------------------------------------------------------------------

  function requireReader(storage) {
    if (!storage || typeof storage.getItem !== "function") {
      fail("浏览器本地存储不可用，无法读取已保存账号。");
    }
  }

  function requireWriter(storage) {
    requireReader(storage);
    if (typeof storage.setItem !== "function") {
      fail("浏览器本地存储不可用，无法保存账号。");
    }
  }

  function storageGet(storage, name) {
    try {
      const value = storage.getItem(name);
      return value === null || value === undefined ? null : value;
    } catch {
      fail("浏览器本地存储读取失败，已保存账号未被修改。");
    }
    return null;
  }

  /**
   * Persist one document with a single atomic setItem. localStorage.setItem is
   * atomic, so a failed write leaves the previous value untouched; the value is
   * never restored speculatively because that could overwrite a concurrent write.
   */
  function commitDocument(storage, accounts) {
    const value = JSON.stringify({ version: DOCUMENT_VERSION, accounts });
    try {
      storage.setItem(STORAGE_KEY, value);
    } catch {
      fail("账号保存失败，原有账号数据已保留。");
    }
  }

  function parseDocument(raw, label) {
    let document;
    try {
      document = JSON.parse(raw);
    } catch {
      fail(`${label}不是有效的 JSON，未被修改。`);
    }
    if (!isRecord(document)) fail(`${label}结构无效，未被修改。`);
    if (document.version !== DOCUMENT_VERSION) {
      fail(`${label}版本不受支持（需要 version ${DOCUMENT_VERSION}），未被修改。`);
    }
    if (!Array.isArray(document.accounts)) fail(`${label}缺少账号数组，未被修改。`);
    return validateAccounts(document.accounts, label);
  }

  function parseLegacyDocument(raw) {
    const label = "旧版账号数据";
    let document;
    try {
      document = JSON.parse(raw);
    } catch {
      fail(`${label}不是有效的 JSON，未被修改。`);
    }
    if (!isRecord(document)) fail(`${label}结构无效，未被修改。`);
    if (document.version !== LEGACY_VERSION) fail(`${label}版本不受支持，未被修改。`);
    if (!Array.isArray(document.accounts)) fail(`${label}缺少账号数组，未被修改。`);
    if (document.accounts.length > MAX_ACCOUNTS) {
      fail(`${label}超过 ${MAX_ACCOUNTS} 个账号，未被修改。`);
    }
    // Validate every legacy entry before any write so the migration is atomic.
    const migrated = document.accounts.map((entry, index) => {
      const prefix = `${describeIndex(label, index)}无效：`;
      if (!isRecord(entry)) fail(`${prefix}条目不是对象，未被修改。`);
      if (hasOwn(entry, "provider") && entry.provider !== "chatflows") {
        fail(`${prefix}提供方不受支持，未被修改。`);
      }
      if (hasOwn(entry, "site")) {
        const legacySite = normalizeSite(entry.site);
        if (legacySite !== CHATFLOWS_SITE) fail(`${prefix}站点不受支持，未被修改。`);
      }
      const converted = {
        provider: "chatflows",
        site: CHATFLOWS_SITE,
        id: entry.id,
        name: entry.name,
        email: entry.email,
        token: entry.token,
      };
      if (hasOwn(entry, "refresh_token")) converted.refresh_token = entry.refresh_token;
      try {
        return validateAccount(converted);
      } catch (error) {
        fail(`${prefix}${error.message}，未被修改。`);
      }
      return null;
    });
    // Chatflows v1 records were keyed by numeric ID only; the legacy writer already
    // rejected repeated IDs, so a repeated identity here means a hand-edited backup.
    assertUniqueMigrated(migrated, label);
    return migrated;
  }

  /**
   * Read validated accounts. Missing data yields []. A v2 document is used
   * verbatim; the legacy v1 document is validated in full and migrated once,
   * and is then kept untouched as the rollback backup.
   */
  function read(storage) {
    requireReader(storage);
    const current = storageGet(storage, STORAGE_KEY);
    if (current !== null) return parseDocument(current, "已保存账号数据");
    const legacy = storageGet(storage, LEGACY_STORAGE_KEY);
    if (legacy === null) return [];
    const migrated = parseLegacyDocument(legacy);
    commitDocument(storage, migrated);
    return migrated;
  }

  /**
   * Replace all accounts with exactly one atomic write. Existing data is
   * validated first (v2 or a full v1 backup), so damaged data is reported and
   * left untouched instead of being overwritten.
   */
  function write(storage, accounts) {
    requireWriter(storage);
    const validated = validateAccounts(accounts, "待保存账号");
    const current = storageGet(storage, STORAGE_KEY);
    if (current !== null) {
      parseDocument(current, "已保存账号数据");
    } else {
      const legacy = storageGet(storage, LEGACY_STORAGE_KEY);
      if (legacy !== null) parseLegacyDocument(legacy);
    }
    commitDocument(storage, validated);
    return validated;
  }

  // ---------------------------------------------------------------------------
  // Collection helpers
  // ---------------------------------------------------------------------------

  function upsert(accounts, entry) {
    const current = validateAccounts(accounts, "现有账号");
    let accepted;
    try {
      accepted = validateAccount(entry);
    } catch (error) {
      fail(`待保存账号无效：${error.message}`);
    }
    const identity = key(accepted);
    const index = current.findIndex((account) => key(account) === identity);
    if (index < 0) {
      if (current.length >= MAX_ACCOUNTS) fail(`账号数量不能超过 ${MAX_ACCOUNTS} 个。`);
      return [...current, accepted];
    }
    return current.map((account, position) => (position === index ? accepted : account));
  }

  function remove(accounts, identity) {
    const current = validateAccounts(accounts, "现有账号");
    if (typeof identity !== "string") fail("账号身份标识必须是字符串。");
    const remaining = current.filter((account) => key(account) !== identity);
    if (remaining.length === current.length) fail("没有找到要删除的账号（身份标识不匹配）。");
    return remaining;
  }

  // ---------------------------------------------------------------------------
  // Import / export
  // ---------------------------------------------------------------------------

  function utf8ByteLength(text) {
    let bytes = 0;
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
          && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
      if (bytes > MAX_IMPORT_BYTES) return bytes;
    }
    return bytes;
  }

  /** Validate a whole portable document; nothing is written. */
  function parseImport(text) {
    if (typeof text !== "string") fail("导入内容必须是 JSON 字符串。");
    if (utf8ByteLength(text) > MAX_IMPORT_BYTES) fail("导入文件超过 2 MiB 上限，未导入任何账号。");
    let document;
    try {
      document = JSON.parse(text);
    } catch {
      fail("导入文件不是有效的 JSON，未导入任何账号。");
    }
    if (!isRecord(document)) fail("导入文件结构无效，未导入任何账号。");
    if (document.format !== EXPORT_FORMAT) {
      fail(`导入文件格式不受支持（需要 format "${EXPORT_FORMAT}"），未导入任何账号。`);
    }
    if (document.version !== DOCUMENT_VERSION) {
      fail(`导入文件版本不受支持（需要 version ${DOCUMENT_VERSION}），未导入任何账号。`);
    }
    if (!Array.isArray(document.accounts)) fail("导入文件缺少账号数组，未导入任何账号。");
    return validateAccounts(document.accounts, "导入文件");
  }

  /**
   * Merge validated incoming accounts into current accounts.
   * policy "skip" keeps the existing record, "replace" stores the incoming one.
   */
  function merge(accounts, incoming, policy) {
    if (policy !== "skip" && policy !== "replace") fail("重复账号处理策略必须是 skip 或 replace。");
    const merged = validateAccounts(accounts, "现有账号");
    const additions = validateAccounts(incoming, "导入文件");
    const positions = new Map(merged.map((account, index) => [key(account), index]));
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const account of additions) {
      const identity = key(account);
      const position = positions.get(identity);
      if (position === undefined) {
        if (merged.length >= MAX_ACCOUNTS) fail(`账号数量不能超过 ${MAX_ACCOUNTS} 个。`);
        positions.set(identity, merged.length);
        merged.push(account);
        added += 1;
      } else if (policy === "replace") {
        merged[position] = account;
        updated += 1;
      } else {
        skipped += 1;
      }
    }
    return { accounts: merged, added, updated, skipped };
  }

  function exportText(accounts) {
    return JSON.stringify({
      format: EXPORT_FORMAT,
      version: DOCUMENT_VERSION,
      accounts: validateAccounts(accounts, "导出账号"),
    }, null, 2);
  }

  return Object.freeze({
    STORAGE_KEY,
    LEGACY_STORAGE_KEY,
    EXPORT_FORMAT,
    VERSION: DOCUMENT_VERSION,
    LEGACY_VERSION,
    CHATFLOWS_SITE,
    MAX_ACCOUNTS,
    MAX_IMPORT_BYTES,
    read,
    write,
    key,
    normalizeSite,
    validateAccount,
    upsert,
    remove,
    parseImport,
    merge,
    exportText,
  });
});
