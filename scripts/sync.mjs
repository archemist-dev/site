// Copies articles from the Archemist vault into src/content/articles/.
//
//   npm run sync                         every published paste-ready note in Topics/ and Published/
//   npm run sync -- "Your Payload Is Too Big"   one topic
//   npm run sync -- "<topic>" --slug payload-encoding
//   npm run sync -- --drafts             also unpublished ones, as drafts (local preview; don't commit)
//
// Source: "<topic> - paste-ready.md" (title, cover, body with [IMAGE n] markers) and the
// master note next to it (publish_date, pillar, site flag, LinkedIn URL). Nothing else leaves the vault.
// An article is published once its master note says `site: ready` in the frontmatter (the site goes
// first, LinkedIn after) or holds the LinkedIn article URL; before that it is skipped, so its text
// never reaches the public repo early.
// Diagrams go to public/articles/<slug>/ as plain PNGs (Medium's importer needs real image URLs).
// Vault path: ARCHEMIST_VAULT, or ../../Archemist from this repo.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VAULT = resolve(process.env.ARCHEMIST_VAULT ?? join(ROOT, '..', '..', 'Archemist'));
const OUT = join(ROOT, 'src', 'content', 'articles');
const PUBLIC = join(ROOT, 'public', 'articles');
const FOLDERS = ['Topics', 'Published'];
const SUFFIX = ' - paste-ready.md';

const args = process.argv.slice(2);
const drafts = args.includes('--drafts');
if (drafts) args.splice(args.indexOf('--drafts'), 1);
const slugFlag = args.indexOf('--slug');
const slugArg = slugFlag >= 0 ? args.splice(slugFlag, 2)[1] : undefined;
const topicArg = args[0];

if (!existsSync(VAULT)) fail(`Vault not found at ${VAULT}. Set ARCHEMIST_VAULT.`);

const notes = FOLDERS.flatMap((folder) => {
	const dir = join(VAULT, folder);
	return existsSync(dir) ? readdirSync(dir).map((file) => ({ dir, file })) : [];
});
const pasteReady = notes.filter(({ file }) => file.endsWith(SUFFIX));
const targets = topicArg ? pasteReady.filter(({ file }) => file === topicArg + SUFFIX) : pasteReady;

if (targets.length === 0) fail(topicArg ? `No "${topicArg}${SUFFIX}" in ${FOLDERS.join(' or ')}.` : 'No paste-ready notes found.');
if (slugArg && targets.length > 1) fail('--slug needs a single topic.');

for (const target of targets) syncTopic(target);

function syncTopic({ dir, file }) {
	const topic = file.slice(0, -SUFFIX.length);
	const master = findMaster(topic);
	const meta = frontmatter(master.text);
	const source = readFileSync(join(dir, file), 'utf8');

	const title = header(source, 'Title');
	const coverPath = header(source, 'Cover');
	const coverAlt = header(source, 'Cover alt text');
	const body = source.slice(source.search(/^---\s*$/m)).replace(/^---\s*$/m, '');

	const linkedin = master.text.match(/https:\/\/www\.linkedin\.com\/pulse\/[^\s)>\]]+/)?.[0];
	// A long video on YouTube: `video: <url>` in the master note's frontmatter; the page embeds it under the title.
	const video = String(meta.video ?? '').match(/(?:youtu\.be\/|[?&]v=|\/embed\/)([\w-]{11})/)?.[1];
	const labs = body.match(/https:\/\/github\.com\/archemist-dev\/labs\/tree\/main\/[\w.-]+/)?.[0];
	const slug = slugArg ?? (labs ? basename(labs).replace(/^\d+-/, '') : kebab(topic));
	if (!meta.publish_date) fail(`${master.file}: no publish_date.`);
	const ready = String(meta.site ?? '').trim() === 'ready' || Boolean(linkedin);
	if (!ready && !drafts) {
		console.log(`skip   ${topic} (not site: ready, no LinkedIn URL yet)`);
		return;
	}

	const folder = join(OUT, slug);
	const images = join(PUBLIC, slug);
	for (const dir of [folder, images]) {
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
	}
	copyImage(coverPath, join(folder, 'cover.png'));
	// The other mode's cover, when the vault has it ("<name> Cover.png" and "<name> Cover Light.png"):
	// article cards show the one that matches the reader's theme; cover.png stays the link-preview image.
	const namedLight = / Light\.png$/.test(coverPath);
	const otherPath = namedLight ? coverPath.replace(/ Light\.png$/, '.png') : coverPath.replace(/\.png$/, ' Light.png');
	const otherName = namedLight ? 'cover-dark.png' : 'cover-light.png';
	const hasOther = existsSync(join(VAULT, otherPath));
	if (hasOther) copyImage(otherPath, join(folder, otherName));

	const lines = body.split(/\r?\n/);
	const out = [];
	for (let i = 0; i < lines.length; i++) {
		const image = lines[i].match(/^\*\*\[IMAGE \d+: (.+?)\]\*\*\s*$/);
		if (image) {
			const altLine = lines[i + 1]?.match(/^Alt text:\s*(.+)$/);
			if (!altLine) fail(`${file}: no "Alt text:" line under ${lines[i]}`);
			const name = imageName(image[1]);
			copyImage(image[1], join(images, name));
			// "<name> Light.png" next to it: light is the default (Medium imports it), dark when the reader's device is dark.
			const lightPath = image[1].replace(/\.png$/, ' Light.png');
			if (existsSync(join(VAULT, lightPath))) {
				const lightName = name.replace(/\.png$/, '-light.png');
				copyImage(lightPath, join(images, lightName));
				const alt = altLine[1].replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
				// "<name> Phone.png" and "<name> Phone Light.png": a portrait version with large type for narrow screens.
				// The dark source goes first, so a dark phone takes it; Base.astro rewrites the media for a forced theme.
				const phonePath = image[1].replace(/\.png$/, ' Phone.png');
				const phoneLightPath = image[1].replace(/\.png$/, ' Phone Light.png');
				const phone = [];
				if (existsSync(join(VAULT, phonePath)) && existsSync(join(VAULT, phoneLightPath))) {
					const phoneName = name.replace(/\.png$/, '-phone.png');
					const phoneLightName = name.replace(/\.png$/, '-phone-light.png');
					copyImage(phonePath, join(images, phoneName));
					copyImage(phoneLightPath, join(images, phoneLightName));
					phone.push(
						`<source data-mode="dark" data-phone media="(max-width: 640px) and (prefers-color-scheme: dark)" srcset="/articles/${slug}/${phoneName}">`,
						`<source data-mode="light" data-phone media="(max-width: 640px)" srcset="/articles/${slug}/${phoneLightName}">`,
					);
				}
				out.push(
					'<picture>',
					...phone,
					`<source media="(prefers-color-scheme: dark)" srcset="/articles/${slug}/${name}">`,
					`<img src="/articles/${slug}/${lightName}" alt="${alt}">`,
					'</picture>',
				);
			} else {
				out.push(`![${altLine[1].replace(/[[\]]/g, '')}](/articles/${slug}/${name})`);
			}
			i++;
			continue;
		}
		// The sign-off points to the newsletter; the page has its own subscribe box.
		if (/^\*Archemist:.*\*\s*$/.test(lines[i])) continue;
		out.push(lines[i]);
	}
	const markdown = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();

	const leftovers = markdown.match(/\[\[|\[IMAGE|!\[\[/g);
	if (leftovers) fail(`${file}: Obsidian syntax left in the body (${leftovers.join(', ')}).`);

	const description = markdown
		.split(/\n\s*\n/)
		.find((paragraph) => !/^[#!*-]/.test(paragraph.trim()))
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\*\*|__|\*|`/g, '')
		.trim();

	const data = {
		title,
		description,
		pubDate: String(meta.publish_date),
		pillar: meta.pillar ?? 'architecture',
		cover: './cover.png',
		...(hasOther && { [namedLight ? 'coverDark' : 'coverLight']: `./${otherName}` }),
		coverAlt,
		...(linkedin && { linkedin }),
		...(labs && { labs }),
		...(video && { video }),
		draft: !ready,
	};
	const yaml = Object.entries(data)
		.map(([key, value]) => `${key}: ${typeof value === 'boolean' ? value : JSON.stringify(value)}`)
		.join('\n');

	writeFileSync(join(folder, 'index.md'), `---\n${yaml}\n---\n\n${markdown}\n`);
	console.log(`${data.draft ? 'draft' : 'live '}  /articles/${slug}/  <- ${topic}`);
}

function findMaster(topic) {
	const match = notes.find(
		({ file }) => file.endsWith('.md') && !file.endsWith(SUFFIX) && (file === `${topic}.md` || file.startsWith(`${topic} - `)),
	);
	if (!match) fail(`No master note for "${topic}".`);
	return { ...match, text: readFileSync(join(match.dir, match.file), 'utf8') };
}

function frontmatter(text) {
	const block = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
	return Object.fromEntries(
		block
			.split(/\r?\n/)
			.map((line) => line.match(/^([\w-]+):\s*(.*?)\s*(#.*)?$/))
			.filter(Boolean)
			.map(([, key, value]) => [key, value]),
	);
}

function header(text, name) {
	const value = text.match(new RegExp(`^\\*\\*${name}:\\*\\*\\s*(.+)$`, 'm'))?.[1]?.trim();
	if (!value) fail(`Paste-ready note has no **${name}:** line.`);
	return value;
}

function copyImage(vaultPath, to) {
	const from = join(VAULT, vaultPath);
	if (!existsSync(from)) fail(`Image not found: ${vaultPath}`);
	copyFileSync(from, to);
}

// "Diagrams/Payload - 1 Size.png" -> "1-size.png"
function imageName(vaultPath) {
	const name = basename(vaultPath, '.png');
	return `${kebab(name.includes(' - ') ? name.slice(name.indexOf(' - ') + 3) : name)}.png`;
}

function kebab(text) {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
}

function fail(message) {
	console.error(`sync: ${message}`);
	process.exit(1);
}
