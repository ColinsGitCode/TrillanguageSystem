const fs = require('fs');
const path = require('path');
const log = require('../../lib/logger').child({ module: 'svc/file-manager' });
const { normalizeCardType, RECORDS_TIMEZONE } = require('../../lib/serverConfig');

// Inherit the base path from server.js logic (or environment variable)
const RECORDS_PATH = process.env.RECORDS_PATH || '/data/trilingual_records';
// If running locally without docker and without env, fallback to a local desktop path for safety is handled in server.js usually.
// But here we rely on process.env.RECORDS_PATH. 
// In server.js: const baseDir = path.resolve(RECORDS_PATH);
// We will resolve it similarly.

const baseDir = path.resolve(RECORDS_PATH);
let timezoneWarningPrinted = false;

function getTodayFolderName() {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: RECORDS_TIMEZONE,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(new Date());
        const year = parts.find((part) => part.type === 'year')?.value;
        const month = parts.find((part) => part.type === 'month')?.value;
        const day = parts.find((part) => part.type === 'day')?.value;
        if (year && month && day) {
            return `${year}${month}${day}`;
        }
    } catch (err) {
        if (!timezoneWarningPrinted) {
            timezoneWarningPrinted = true;
            log.warn({ recordsTimezone: RECORDS_TIMEZONE }, 'invalid RECORDS_TIMEZONE, falling back to system local date');
        }
    }

    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, '0');
    const day = String(today.getDate()).padStart(2, '0');
    return `${year}${month}${day}`;
}

// True when `child` is strictly inside `parent`. A bare prefix test is not
// enough: it accepted the parent itself (folder "." read the records root,
// where the SQLite database lives) and siblings sharing a prefix
// ("../20260101x" from folder 20260101).
function isStrictlyInside(parent, child) {
    const relative = path.relative(parent, child);
    return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}

function realPathOrNull(target) {
    try {
        return fs.realpathSync(target);
    } catch (err) {
        return null;
    }
}

// The string tests catch "." and "../", but not symbolic links: a folder or a
// file in the records volume that links elsewhere would still be followed by
// stat and read. Containment is therefore checked again on real paths, and the
// real path is what callers read, so no link is followed after the check.
function resolveFolder(folderName) {
    const safeName = folderName || '';
    const folderPath = path.resolve(path.join(baseDir, safeName));
    if (!isStrictlyInside(baseDir, folderPath)) return null;
    const realBase = realPathOrNull(baseDir);
    const realFolder = realPathOrNull(folderPath);
    if (!realBase || !realFolder || !isStrictlyInside(realBase, realFolder)) return null;
    if (!fs.statSync(realFolder).isDirectory()) return null;
    return realFolder;
}

function resolveFileInFolder(folderName, filename) {
    const folderPath = resolveFolder(folderName);
    if (!folderPath) throw new Error('Folder not found');
    const filePath = path.resolve(path.join(folderPath, filename || ''));
    if (!isStrictlyInside(folderPath, filePath)) throw new Error('Invalid file path');
    const realFile = realPathOrNull(filePath);
    if (!realFile) throw new Error('File not found');
    if (!isStrictlyInside(folderPath, realFile)) throw new Error('Invalid file path');
    if (!fs.statSync(realFile).isFile()) throw new Error('File not found');
    return realFile;
}

function readMetaInfo(metaPath) {
    try {
        if (!fs.existsSync(metaPath)) return null;
        const raw = fs.readFileSync(metaPath, 'utf-8');
        const data = JSON.parse(raw);
        const createdAtRaw = typeof data.created_at === 'string' ? data.created_at.trim() : '';
        const createdAtMs = createdAtRaw ? Date.parse(createdAtRaw) : NaN;
        if (!data || typeof data !== 'object') return null;
        return {
            phrase: typeof data.phrase === 'string' ? data.phrase.trim() : '',
            cardType: typeof data.card_type === 'string' ? data.card_type.trim().toLowerCase() : '',
            sourceMode: typeof data.source_mode === 'string' ? data.source_mode.trim().toLowerCase() : '',
            createdAt: createdAtRaw || '',
            createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : null
        };
    } catch (err) {
        return null;
    }
}

function readMarkdownTitle(mdPath) {
    try {
        if (!fs.existsSync(mdPath)) return null;
        const raw = fs.readFileSync(mdPath, 'utf-8');
        const lines = raw.split(/\r?\n/);
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            if (trimmed.startsWith('#')) {
                const title = trimmed.replace(/^#+\s*/, '').trim();
                if (title) return title;
            } else {
                return trimmed;
            }
        }
    } catch (err) {
        return null;
    }
    return null;
}

function getDisplayMeta(folderPath, baseName) {
    const metaPath = path.join(folderPath, `${baseName}.meta.json`);
    const meta = readMetaInfo(metaPath);
    const cardType = normalizeCardType(meta?.cardType);
    const markdownTitle = readMarkdownTitle(path.join(folderPath, `${baseName}.md`));
    const title = cardType === 'scenario_phrase'
        ? (markdownTitle || meta?.phrase || baseName)
        : (meta?.phrase || markdownTitle || baseName);
    return {
        title,
        cardType,
        createdAtMs: meta?.createdAtMs || null
    };
}

function listFoldersWithHtml() {
    if (!fs.existsSync(baseDir)) return [];
    return fs
        .readdirSync(baseDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .filter((entry) => {
            const dirPath = path.join(baseDir, entry.name);
            return fs
                .readdirSync(dirPath, { withFileTypes: true })
                .some((f) => f.isFile() && f.name.toLowerCase().endsWith('.html'));
        })
        .map((entry) => entry.name)
        .sort();
}

function listHtmlFilesInFolder(folderName) {
    const folderPath = resolveFolder(folderName);
    if (!folderPath) return [];
    const htmlFiles = fs
        .readdirSync(folderPath, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.html'))
        .map((entry) => {
            const file = entry.name;
            const fullPath = path.join(folderPath, file);
            let fileMtimeMs = 0;
            try {
                fileMtimeMs = fs.statSync(fullPath).mtimeMs || 0;
            } catch (err) {}

            const baseName = file.replace(/\.html$/i, '');
            const meta = getDisplayMeta(folderPath, baseName);
            return {
                file,
                title: meta.title,
                cardType: meta.cardType,
                sortTimeMs: meta.createdAtMs || fileMtimeMs || 0
            };
        })
        .sort((a, b) => {
            if (b.sortTimeMs !== a.sortTimeMs) return b.sortTimeMs - a.sortTimeMs;
            return a.file.localeCompare(b.file, 'zh-Hans-CN');
        });

    return htmlFiles.map((item) => ({
        file: item.file,
        title: item.title,
        cardType: item.cardType
    }));
}

function readFileInFolder(folderName, filename) {
    const filePath = resolveFileInFolder(folderName, filename);
    const ext = path.extname(filePath).toLowerCase();
    if (['.md', '.html', '.json', '.txt'].includes(ext)) {
        return fs.readFileSync(filePath, 'utf-8');
    }
    return fs.readFileSync(filePath);
}

function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deleteRecordFiles(folderName, baseName, { retainedFiles, exactPaths = [], onError = () => {} }) {
    const folderPath = resolveFolder(folderName);
    if (!folderPath) throw new Error('Folder not found');
    const rawBase = String(baseName || '');
    const trimmedBase = rawBase.trim();
    if (!trimmedBase) throw new Error('Base name required');

    // 兼容历史脏数据：老文件名可能包含前导空格，删除时同时匹配 raw/trimmed。
    const baseVariants = Array.from(new Set([rawBase, trimmedBase].filter(Boolean)));
    const candidates = new Set();
    baseVariants.forEach((base) => {
        candidates.add(`${base}.md`);
        candidates.add(`${base}.html`);
        candidates.add(`${base}.meta.json`);
        candidates.add(`${base}.training.v1.json`);
    });

    const audioRegexes = baseVariants.map(
        (base) => new RegExp(`^${escapeRegex(base)}_[\\w-]+\\.(wav|mp3|m4a)$`, 'i')
    );
    const trainingRegexes = baseVariants.map(
        (base) => new RegExp(`^${escapeRegex(base)}\\.training\\.v\\d+\\.json$`, 'i')
    );
    const files = fs.readdirSync(folderPath, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);

    // Compare configured and real paths (e.g. /var -> /private/var). Only
    // unlink ordinary files in this folder, even when using historical DB paths.
    const configured = path.resolve(baseDir, folderName);
    const names = new Set(files.filter(name => candidates.has(name)
        || audioRegexes.some(re => re.test(name)) || trainingRegexes.some(re => re.test(name))));
    for (const file of exactPaths) {
        const parent = path.dirname(path.resolve(file));
        if (parent === configured || parent === folderPath) names.add(path.basename(file));
    }
    const paths = [...names].map(name => [path.join(folderPath, name), path.join(configured, name)]);
    const retained = retainedFiles(folderName, rawBase, paths.flat());
    const deleted = [];
    for (const [filePath, alias] of paths) {
        if (retained.has(filePath) || retained.has(alias)) continue;
        try {
            if (!fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) continue;
            fs.unlinkSync(filePath);
            deleted.push(filePath);
        } catch (err) {
            log.warn({ err, filePath }, 'delete: failed to remove file');
            onError(filePath, err);
        }
    }
    return deleted;
}

/**
 * Ensures the target directory for today exists (YYYYMMDD).
 * @returns {string} The full path to today's directory.
 */
function ensureTodayDirectory() {
    const folderName = getTodayFolderName();
    
    const targetDir = path.join(baseDir, folderName);
    
    if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
    }
    
    return { targetDir, folderName };
}

/**
 * Ensures a specific folder exists under records path.
 * @param {string} folderName - Target folder name (for example: YYYYMMDD).
 * @returns {{targetDir: string, folderName: string}} Ensured folder info.
 */
function ensureFolderDirectory(folderName) {
    const safeName = String(folderName || '').trim();
    if (!safeName) {
        return ensureTodayDirectory();
    }

    if (!/^[\w.-]+$/.test(safeName)) {
        throw new Error('Invalid folder name');
    }

    const targetDir = path.resolve(path.join(baseDir, safeName));
    if (!targetDir.startsWith(baseDir)) {
        throw new Error('Invalid folder path');
    }

    if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
    }
    if (!fs.statSync(targetDir).isDirectory()) {
        throw new Error('Target path is not a directory');
    }

    return { targetDir, folderName: safeName };
}

/**
 * Builds a safe base filename for generated assets.
 * @param {string} phrase - The input phrase.
 * @param {string} targetDir - Folder used to check for duplicates.
 * @returns {string} Safe filename base.
 */
function buildBaseName(phrase, targetDir) {
    const raw = String(phrase || '').trim().replace(/\s+/g, ' ');
    let base = raw
        .replace(/[\\/:*?"<>|]/g, '')
        .replace(/[\u0000-\u001F]/g, '')
        .trim()
        .replace(/^\.+$/g, '');
    if (!base || base === '.' || base === '..') {
        base = 'phrase';
    }

    if (!targetDir || !fs.existsSync(targetDir)) {
        return base;
    }

    const files = fs.readdirSync(targetDir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);

    const hasConflict = (candidate) => {
        const lowerCandidate = candidate.toLowerCase();
        return files.some((file) => {
            const lowerFile = file.toLowerCase();
            return (
                lowerFile === `${lowerCandidate}.md` ||
                lowerFile === `${lowerCandidate}.html` ||
                lowerFile.startsWith(`${lowerCandidate}_`)
            );
        });
    };

    if (!hasConflict(base)) {
        return base;
    }

    let index = 2;
    let candidate = `${base} (${index})`;
    while (hasConflict(candidate)) {
        index += 1;
        candidate = `${base} (${index})`;
    }
    return candidate;
}

/**
 * Saves generated content to files.
 * @param {string} phrase - The input phrase (used for filename).
 * @param {Object} content - The JSON object containing markdown and html.
 * @param {Object} options - Additional options.
 * @param {string} options.baseName - Pre-built filename base.
 * @returns {Object} Result paths.
 */
function saveGeneratedFiles(phrase, content, options = {}) {
    const ensured = options.targetDir ? null : ensureTodayDirectory();
    const targetDir = options.targetDir || ensured.targetDir;
    const folderName = options.folderName || ensured.folderName;
    const baseName = options.baseName || buildBaseName(phrase, targetDir);
    const mdPath = path.join(targetDir, `${baseName}.md`);
    const htmlPath = path.join(targetDir, `${baseName}.html`);
    
    fs.writeFileSync(mdPath, content.markdown_content, 'utf-8');
    fs.writeFileSync(htmlPath, content.html_content, 'utf-8');
    const metaPath = path.join(targetDir, `${baseName}.meta.json`);
    const displayPhrase = String(phrase || '').trim();
    const cardType = normalizeCardType(options.cardType);
    const sourceMode = String(options.sourceMode || '').trim().toLowerCase();
    const meta = {
        phrase: displayPhrase,
        created_at: new Date().toISOString(),
        card_type: cardType,
        source_mode: sourceMode || null
    };
    if (options.sourceContext && Object.keys(options.sourceContext).length) {
        meta.source_context = options.sourceContext;
    }
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf-8');
    
    return {
        folder: folderName,
        baseName,
        targetDir,
        files: [`${baseName}.md`, `${baseName}.html`],
        absPaths: { md: mdPath, html: htmlPath, meta: metaPath }
    };
}

function createGenerationStagingArea({ targetDir, folderName, baseName }) {
    const resolvedTarget = path.resolve(String(targetDir || ''));
    if (!resolvedTarget.startsWith(baseDir) || !fs.existsSync(resolvedTarget)) {
        throw new Error('Invalid generation target directory');
    }
    const stagingRoot = path.join(resolvedTarget, '.staging');
    fs.mkdirSync(stagingRoot, { recursive: true });
    const safePrefix = String(baseName || 'card').replace(/[^\w.-]+/gu, '_').slice(0, 48) || 'card';
    const stagingDir = fs.mkdtempSync(path.join(stagingRoot, `${safePrefix}-`));
    return {
        targetDir: resolvedTarget,
        folderName,
        baseName,
        stagingRoot,
        stagingDir,
    };
}

function publishStagedGeneration(stage) {
    const entries = fs.readdirSync(stage.stagingDir, { withFileTypes: true });
    if (!entries.length || entries.some((entry) => !entry.isFile())) {
        throw new Error('Generation staging area must contain files only');
    }
    const moves = entries.map((entry) => ({
        source: path.join(stage.stagingDir, entry.name),
        target: path.join(stage.targetDir, entry.name),
    }));
    const conflict = moves.find((move) => fs.existsSync(move.target));
    if (conflict) throw new Error(`Generation target already exists: ${path.basename(conflict.target)}`);

    const publishedPaths = [];
    try {
        for (const move of moves) {
            fs.renameSync(move.source, move.target);
            publishedPaths.push(move.target);
        }
    } catch (error) {
        for (const publishedPath of publishedPaths.reverse()) {
            const source = path.join(stage.stagingDir, path.basename(publishedPath));
            if (fs.existsSync(publishedPath)) fs.renameSync(publishedPath, source);
        }
        throw error;
    }

    fs.rmSync(stage.stagingDir, { recursive: true, force: true });
    if (fs.existsSync(stage.stagingRoot) && fs.readdirSync(stage.stagingRoot).length === 0) {
        fs.rmdirSync(stage.stagingRoot);
    }
    return {
        publishedPaths,
        absPaths: {
            md: path.join(stage.targetDir, `${stage.baseName}.md`),
            html: path.join(stage.targetDir, `${stage.baseName}.html`),
            meta: path.join(stage.targetDir, `${stage.baseName}.meta.json`),
        },
    };
}

function cleanupGenerationArtifacts({ stagingDir, stagingRoot, publishedPaths = [] } = {}) {
    for (const filePath of publishedPaths) {
        if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) fs.unlinkSync(filePath);
    }
    if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true });
    if (stagingRoot && fs.existsSync(stagingRoot) && fs.readdirSync(stagingRoot).length === 0) {
        fs.rmdirSync(stagingRoot);
    }
}

module.exports = {
    saveGeneratedFiles,
    buildBaseName,
    ensureTodayDirectory,
    ensureFolderDirectory,
    listFoldersWithHtml,
    listHtmlFilesInFolder,
    readFileInFolder,
    resolveFileInFolder,
    deleteRecordFiles,
    createGenerationStagingArea,
    publishStagedGeneration,
    cleanupGenerationArtifacts,
};
