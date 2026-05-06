/*
 * PDF Bundler for AI — Obsidian Plugin
 * Bundles vault notes into a single PDF optimized for AI ingestion.
 */

const { Plugin, Modal, Setting, Notice, TFile, TFolder, PluginSettingTab, normalizePath } = require('obsidian');

// ─── Default Settings ────────────────────────────────────────────────────────

const DEFAULT_SETTINGS = {
	outputFolder: 'PDF Bundles',
	includeMetadata: true,
	includeBacklinks: true,
	includeForwardLinks: true,
	maxLinkDepth: 1,
	pageBreakBetweenNotes: true,
	includeToc: true,
	fontSizePt: 11,
	defaultScope: 'linked', // 'vault' | 'folder' | 'linked'
};

// ─── Main Plugin ─────────────────────────────────────────────────────────────

class PDFBundlerPlugin extends Plugin {
	async onload() {
		await this.loadSettings();

		// Right-click context menu on file explorer
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (file instanceof TFile && file.extension === 'md') {
					menu.addItem((item) => {
						item
							.setTitle('📄 Bundle to PDF for AI')
							.setIcon('file-text')
							.onClick(() => new BundleModal(this.app, this, file).open());
					});
				}
			})
		);

		// Command palette entry
		this.addCommand({
			id: 'bundle-active-note-to-pdf',
			name: 'Bundle active note to PDF for AI',
			checkCallback: (checking) => {
				const activeFile = this.app.workspace.getActiveFile();
				if (activeFile && activeFile.extension === 'md') {
					if (!checking) new BundleModal(this.app, this, activeFile).open();
					return true;
				}
				return false;
			},
		});

		this.addSettingTab(new PDFBundlerSettingTab(this.app, this));
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

// ─── Bundle Modal ─────────────────────────────────────────────────────────────

class BundleModal extends Modal {
	constructor(app, plugin, sourceFile) {
		super(app);
		this.plugin = plugin;
		this.sourceFile = sourceFile;
		this.config = {
			scope: plugin.settings.defaultScope,
			selectedFolders: [],
			outputName: sanitizeFileName(sourceFile.basename) + '_bundle',
			outputFolder: plugin.settings.outputFolder,
			includeBacklinks: plugin.settings.includeBacklinks,
			includeForwardLinks: plugin.settings.includeForwardLinks,
			maxLinkDepth: plugin.settings.maxLinkDepth,
			includeToc: plugin.settings.includeToc,
			includeMetadata: plugin.settings.includeMetadata,
			pageBreakBetweenNotes: plugin.settings.pageBreakBetweenNotes,
		};
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('pdf-bundler-modal');
		this.render();
	}

	render() {
		const { contentEl } = this;
		contentEl.empty();

		// Header
		const header = contentEl.createDiv('pbm-header');
		header.createEl('div', { cls: 'pbm-icon', text: '📄' });
		const titles = header.createDiv('pbm-titles');
		titles.createEl('h2', { text: 'Bundle to PDF for AI' });
		titles.createEl('p', { text: `Source: ${this.sourceFile.basename}`, cls: 'pbm-subtitle' });

		// Body
		const body = contentEl.createDiv('pbm-body');

		// ── Scope section ──
		this.renderSection(body, '🗂 Scope', (sec) => {
			const scopeRow = sec.createDiv('pbm-scope-row');

			const scopes = [
				{ id: 'linked', label: 'Linked Notes', icon: '🔗' },
				{ id: 'folder', label: 'Folder(s)', icon: '📁' },
				{ id: 'vault', label: 'Entire Vault', icon: '🏛' },
			];

			scopes.forEach(({ id, label, icon }) => {
				const btn = scopeRow.createEl('button', { cls: 'pbm-scope-btn' });
				btn.createEl('span', { cls: 'pbm-scope-icon', text: icon });
				btn.createEl('span', { cls: 'pbm-scope-label', text: label });
				if (this.config.scope === id) btn.addClass('active');
				btn.onclick = () => {
					this.config.scope = id;
					this.render();
				};
			});
		});

		// ── Linked notes options ──
		if (this.config.scope === 'linked') {
			this.renderSection(body, '🔗 Link Options', (sec) => {
				this.renderToggle(sec, 'Include forward links (notes this note links to)', this.config.includeForwardLinks, (v) => this.config.includeForwardLinks = v);
				this.renderToggle(sec, 'Include backlinks (notes that link to this note)', this.config.includeBacklinks, (v) => this.config.includeBacklinks = v);

				const depthRow = sec.createDiv('pbm-row');
				depthRow.createEl('label', { text: 'Link depth', cls: 'pbm-label' });
				const depthSel = depthRow.createEl('select', { cls: 'pbm-select' });
				[1, 2, 3].forEach((d) => {
					const opt = depthSel.createEl('option', { text: `${d} level${d > 1 ? 's' : ''}`, value: String(d) });
					if (this.config.maxLinkDepth === d) opt.selected = true;
				});
				depthSel.onchange = () => this.config.maxLinkDepth = parseInt(depthSel.value);
			});
		}

		// ── Folder picker ──
		if (this.config.scope === 'folder') {
			this.renderSection(body, '📁 Select Folders', (sec) => {
				const folders = getAllFolders(this.app);
				if (folders.length === 0) {
					sec.createEl('p', { text: 'No folders found in vault.', cls: 'pbm-hint' });
				} else {
					const folderList = sec.createDiv('pbm-folder-list');
					folders.forEach((folder) => {
						const row = folderList.createDiv('pbm-folder-row');
						const cb = row.createEl('input', { type: 'checkbox' });
						cb.checked = this.config.selectedFolders.includes(folder.path);
						cb.onchange = () => {
							if (cb.checked) {
								this.config.selectedFolders.push(folder.path);
							} else {
								this.config.selectedFolders = this.config.selectedFolders.filter(p => p !== folder.path);
							}
						};
						row.createEl('span', { text: folder.path || '/ (root)', cls: 'pbm-folder-name' });
					});
				}

				// Also include linked notes toggle
				this.renderToggle(sec, 'Also include notes linked to/from source note', this.config.includeForwardLinks || this.config.includeBacklinks, (v) => {
					this.config.includeForwardLinks = v;
					this.config.includeBacklinks = v;
				});
			});
		}

		// ── Output section ──
		this.renderSection(body, '💾 Output', (sec) => {
			const nameRow = sec.createDiv('pbm-row');
			nameRow.createEl('label', { text: 'File name', cls: 'pbm-label' });
			const nameInput = nameRow.createEl('input', { type: 'text', cls: 'pbm-input', value: this.config.outputName });
			nameInput.onchange = () => this.config.outputName = nameInput.value.trim() || 'bundle';

			const folderRow = sec.createDiv('pbm-row');
			folderRow.createEl('label', { text: 'Destination folder', cls: 'pbm-label' });
			const folderInput = folderRow.createEl('input', { type: 'text', cls: 'pbm-input', value: this.config.outputFolder });
			folderInput.onchange = () => this.config.outputFolder = folderInput.value.trim();
		});

		// ── Format section ──
		this.renderSection(body, '⚙ Format', (sec) => {
			this.renderToggle(sec, 'Table of contents', this.config.includeToc, (v) => this.config.includeToc = v);
			this.renderToggle(sec, 'Note metadata (tags, dates, path)', this.config.includeMetadata, (v) => this.config.includeMetadata = v);
			this.renderToggle(sec, 'Page break between notes', this.config.pageBreakBetweenNotes, (v) => this.config.pageBreakBetweenNotes = v);
		});

		// ── Action buttons ──
		const actions = contentEl.createDiv('pbm-actions');
		const cancelBtn = actions.createEl('button', { text: 'Cancel', cls: 'pbm-btn pbm-btn-cancel' });
		cancelBtn.onclick = () => this.close();

		const bundleBtn = actions.createEl('button', { cls: 'pbm-btn pbm-btn-primary' });
		bundleBtn.createEl('span', { text: '⚡ Generate PDF' });
		bundleBtn.onclick = () => this.runBundle(bundleBtn);
	}

	renderSection(parent, title, fn) {
		const sec = parent.createDiv('pbm-section');
		sec.createEl('h3', { text: title, cls: 'pbm-section-title' });
		fn(sec);
	}

	renderToggle(parent, label, value, onChange) {
		const row = parent.createDiv('pbm-toggle-row');
		row.createEl('span', { text: label, cls: 'pbm-toggle-label' });
		const toggle = row.createEl('label', { cls: 'pbm-toggle' });
		const input = toggle.createEl('input', { type: 'checkbox' });
		input.checked = value;
		toggle.createEl('span', { cls: 'pbm-toggle-slider' });
		input.onchange = () => onChange(input.checked);
	}

	async runBundle(btn) {
		btn.disabled = true;
		btn.setText('⏳ Bundling…');

		try {
			const files = await this.collectFiles();
			if (files.length === 0) {
				new Notice('⚠ No notes found to bundle.');
				btn.disabled = false;
				btn.setText('⚡ Generate PDF');
				return;
			}

			const html = await this.buildHTML(files);
			await this.exportPDF(html);
			new Notice(`✅ PDF bundled — ${files.length} note${files.length !== 1 ? 's' : ''} included.`);
			this.close();
		} catch (err) {
			console.error('[PDF Bundler]', err);
			new Notice('❌ Bundle failed: ' + err.message);
			btn.disabled = false;
			btn.setText('⚡ Generate PDF');
		}
	}

	// ─── File Collection ───────────────────────────────────────────────────────

	async collectFiles() {
		const allMd = this.app.vault.getMarkdownFiles();
		let fileSet = new Set();

		if (this.config.scope === 'vault') {
			allMd.forEach(f => fileSet.add(f.path));

		} else if (this.config.scope === 'folder') {
			this.config.selectedFolders.forEach(folderPath => {
				allMd.forEach(f => {
					const dir = f.parent ? f.parent.path : '';
					if (dir === folderPath || dir.startsWith(folderPath + '/')) {
						fileSet.add(f.path);
					}
				});
			});
			// If folder scope also wants linked notes
			if (this.config.includeForwardLinks || this.config.includeBacklinks) {
				const linked = await this.getLinkedFiles(this.sourceFile, this.config.maxLinkDepth);
				linked.forEach(p => fileSet.add(p));
			}

		} else {
			// linked scope — start with source file
			fileSet.add(this.sourceFile.path);
			const linked = await this.getLinkedFiles(this.sourceFile, this.config.maxLinkDepth);
			linked.forEach(p => fileSet.add(p));
		}

		// Always include source file
		fileSet.add(this.sourceFile.path);

		// Resolve to TFile objects, source file first
		const ordered = [];
		const sourceTFile = this.app.vault.getAbstractFileByPath(this.sourceFile.path);
		if (sourceTFile instanceof TFile) ordered.push(sourceTFile);

		fileSet.forEach(path => {
			if (path === this.sourceFile.path) return;
			const f = this.app.vault.getAbstractFileByPath(path);
			if (f instanceof TFile) ordered.push(f);
		});

		return ordered;
	}

	async getLinkedFiles(file, depth) {
		const visited = new Set();
		const queue = [{ file, remaining: depth }];

		while (queue.length > 0) {
			const { file: current, remaining } = queue.shift();
			if (visited.has(current.path) || remaining < 0) continue;
			visited.add(current.path);

			if (remaining === 0) continue;

			// Forward links
			if (this.config.includeForwardLinks) {
				const cache = this.app.metadataCache.getFileCache(current);
				const links = cache?.links || [];
				links.forEach(link => {
					const target = this.app.metadataCache.getFirstLinkpathDest(link.link, current.path);
					if (target instanceof TFile && target.extension === 'md' && !visited.has(target.path)) {
						queue.push({ file: target, remaining: remaining - 1 });
					}
				});

				// Also check embeds
				const embeds = cache?.embeds || [];
				embeds.forEach(embed => {
					const target = this.app.metadataCache.getFirstLinkpathDest(embed.link, current.path);
					if (target instanceof TFile && target.extension === 'md' && !visited.has(target.path)) {
						queue.push({ file: target, remaining: remaining - 1 });
					}
				});
			}

			// Backlinks
			if (this.config.includeBacklinks) {
				const backlinks = this.app.metadataCache.getBacklinksForFile(current);
				if (backlinks) {
					Object.keys(backlinks.data).forEach(sourcePath => {
						const f = this.app.vault.getAbstractFileByPath(sourcePath);
						if (f instanceof TFile && f.extension === 'md' && !visited.has(f.path)) {
							queue.push({ file: f, remaining: remaining - 1 });
						}
					});
				}
			}
		}

		return visited;
	}

	// ─── HTML Builder ──────────────────────────────────────────────────────────

	async buildHTML(files) {
		const parts = [];
		const tocEntries = [];
		const now = new Date();

		for (let i = 0; i < files.length; i++) {
			const file = files[i];
			const content = await this.app.vault.cachedRead(file);
			const cache = this.app.metadataCache.getFileCache(file);
			const { frontmatter, body } = splitFrontmatter(content);

			// TOC entry id
			const noteId = `note-${i}`;
			tocEntries.push({ id: noteId, title: file.basename, path: file.path });

			// Note metadata block
			let metaHTML = '';
			if (this.config.includeMetadata) {
				const tags = cache?.tags?.map(t => t.tag).join(', ') || '';
				const fmDate = frontmatter?.date || frontmatter?.created || '';
				const mtime = window.moment ? window.moment(file.stat.mtime).format('YYYY-MM-DD HH:mm') : new Date(file.stat.mtime).toLocaleString();
				metaHTML = `
					<div class="note-meta">
						<span class="meta-item">📁 ${file.path}</span>
						${fmDate ? `<span class="meta-item">📅 ${fmDate}</span>` : ''}
						<span class="meta-item">🕐 ${mtime}</span>
						${tags ? `<span class="meta-item">🏷 ${tags}</span>` : ''}
					</div>`;
			}

			// Convert markdown to simple HTML (basic renderer)
			const bodyHTML = markdownToHTML(body, file, this.app);

			const pageBreak = (this.config.pageBreakBetweenNotes && i > 0) ? 'page-break' : '';

			parts.push(`
				<article class="note ${pageBreak}" id="${noteId}">
					<h1 class="note-title">${escapeHTML(file.basename)}</h1>
					${metaHTML}
					<div class="note-body">${bodyHTML}</div>
				</article>`);
		}

		// TOC
		let tocHTML = '';
		if (this.config.includeToc && tocEntries.length > 1) {
			const items = tocEntries.map((e, i) => `<li><a href="#${e.id}">${i + 1}. ${escapeHTML(e.title)}</a><span class="toc-path">${escapeHTML(e.path)}</span></li>`).join('');
			tocHTML = `
				<section class="toc">
					<h1>Table of Contents</h1>
					<ul>${items}</ul>
				</section>`;
		}

		// Cover page
		const coverHTML = `
			<section class="cover">
				<div class="cover-inner">
					<div class="cover-icon">📄</div>
					<h1>${escapeHTML(this.config.outputName)}</h1>
					<p class="cover-sub">AI Knowledge Bundle</p>
					<div class="cover-meta">
						<span>Source: <strong>${escapeHTML(this.sourceFile.basename)}</strong></span>
						<span>Notes: <strong>${files.length}</strong></span>
						<span>Generated: <strong>${now.toLocaleDateString()} ${now.toLocaleTimeString()}</strong></span>
					</div>
				</div>
			</section>`;

		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>${escapeHTML(this.config.outputName)}</title>
<style>${getPDFStyles()}</style>
</head>
<body>
${coverHTML}
${tocHTML}
<main>${parts.join('\n')}</main>
</body>
</html>`;
	}

	// ─── PDF Export ────────────────────────────────────────────────────────────

	async exportPDF(html) {
		// Ensure output folder exists
		const folderPath = normalizePath(this.config.outputFolder);
		if (!this.app.vault.getAbstractFileByPath(folderPath)) {
			await this.app.vault.createFolder(folderPath);
		}

		const fileName = sanitizeFileName(this.config.outputName) + '.html';
		const filePath = normalizePath(folderPath + '/' + fileName);

		// Write as HTML (Obsidian's PDF export API is not directly accessible from plugins;
		// we write a self-contained HTML that can be printed to PDF via the browser/WebView
		// or opened and printed with Ctrl+P / Share > Print on Android)
		const existing = this.app.vault.getAbstractFileByPath(filePath);
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, html);
		} else {
			await this.app.vault.create(filePath, html);
		}

		// Open the file
		const newFile = this.app.vault.getAbstractFileByPath(filePath);
		if (newFile instanceof TFile) {
			await this.app.workspace.getLeaf(false).openFile(newFile);
		}

		new Notice(`💡 Open the HTML file and use Print → Save as PDF to export.`, 6000);
	}
}

// ─── Settings Tab ─────────────────────────────────────────────────────────────

class PDFBundlerSettingTab extends PluginSettingTab {
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		containerEl.createEl('h2', { text: 'PDF Bundler for AI' });

		new Setting(containerEl)
			.setName('Default output folder')
			.setDesc('Vault folder where bundles are saved.')
			.addText(text => text.setValue(this.plugin.settings.outputFolder)
				.onChange(async v => { this.plugin.settings.outputFolder = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl)
			.setName('Default scope')
			.setDesc('Pre-selected scope when opening the bundle dialog.')
			.addDropdown(drop => drop
				.addOption('linked', 'Linked Notes')
				.addOption('folder', 'Folder(s)')
				.addOption('vault', 'Entire Vault')
				.setValue(this.plugin.settings.defaultScope)
				.onChange(async v => { this.plugin.settings.defaultScope = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl)
			.setName('Default link depth')
			.setDesc('How many hops to follow from source note.')
			.addDropdown(drop => drop
				.addOption('1', '1 level').addOption('2', '2 levels').addOption('3', '3 levels')
				.setValue(String(this.plugin.settings.maxLinkDepth))
				.onChange(async v => { this.plugin.settings.maxLinkDepth = parseInt(v); await this.plugin.saveSettings(); }));

		new Setting(containerEl)
			.setName('Include metadata by default')
			.addToggle(t => t.setValue(this.plugin.settings.includeMetadata)
				.onChange(async v => { this.plugin.settings.includeMetadata = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl)
			.setName('Include table of contents by default')
			.addToggle(t => t.setValue(this.plugin.settings.includeToc)
				.onChange(async v => { this.plugin.settings.includeToc = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl)
			.setName('Page break between notes by default')
			.addToggle(t => t.setValue(this.plugin.settings.pageBreakBetweenNotes)
				.onChange(async v => { this.plugin.settings.pageBreakBetweenNotes = v; await this.plugin.saveSettings(); }));
	}
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getAllFolders(app) {
	const folders = [];
	const recurse = (folder) => {
		folders.push(folder);
		folder.children.forEach(child => {
			if (child instanceof TFolder) recurse(child);
		});
	};
	app.vault.getRoot().children.forEach(child => {
		if (child instanceof TFolder) recurse(child);
	});
	return folders;
}

function splitFrontmatter(content) {
	const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
	if (fmMatch) {
		const fmLines = fmMatch[1].split('\n');
		const frontmatter = {};
		fmLines.forEach(line => {
			const colonIdx = line.indexOf(':');
			if (colonIdx > 0) {
				const key = line.slice(0, colonIdx).trim();
				const val = line.slice(colonIdx + 1).trim().replace(/^["']|["']$/g, '');
				frontmatter[key] = val;
			}
		});
		return { frontmatter, body: fmMatch[2] };
	}
	return { frontmatter: null, body: content };
}

function markdownToHTML(md, file, app) {
	if (!md) return '';

	let html = escapeHTML(md);

	// Headings
	html = html.replace(/^###### (.+)$/gm, '<h6>$1</h6>');
	html = html.replace(/^##### (.+)$/gm, '<h5>$1</h5>');
	html = html.replace(/^#### (.+)$/gm, '<h4>$1</h4>');
	html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
	html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
	html = html.replace(/^# (.+)$/gm, '<h1>$1</h1>');

	// Bold / italic
	html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
	html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
	html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
	html = html.replace(/__(.+?)__/g, '<strong>$1</strong>');
	html = html.replace(/_(.+?)_/g, '<em>$1</em>');

	// Strikethrough
	html = html.replace(/~~(.+?)~~/g, '<del>$1</del>');

	// Inline code
	html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

	// Code blocks
	html = html.replace(/```[\w]*\n([\s\S]*?)```/g, (_, code) => `<pre><code>${code}</code></pre>`);

	// Wikilinks → plain text
	html = html.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<span class="wikilink">$2</span>');
	html = html.replace(/\[\[([^\]]+)\]\]/g, '<span class="wikilink">$1</span>');

	// External links
	html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

	// Horizontal rule
	html = html.replace(/^---$/gm, '<hr>');

	// Blockquotes
	html = html.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');

	// Unordered lists
	html = html.replace(/((?:^[-*+] .+\n?)+)/gm, (block) => {
		const items = block.trim().split('\n').map(l => `<li>${l.replace(/^[-*+] /, '')}</li>`).join('');
		return `<ul>${items}</ul>`;
	});

	// Ordered lists
	html = html.replace(/((?:^\d+\. .+\n?)+)/gm, (block) => {
		const items = block.trim().split('\n').map(l => `<li>${l.replace(/^\d+\. /, '')}</li>`).join('');
		return `<ol>${items}</ol>`;
	});

	// Checkboxes
	html = html.replace(/^- \[x\] (.+)$/gim, '<li class="task done">✅ $1</li>');
	html = html.replace(/^- \[ \] (.+)$/gim, '<li class="task">⬜ $1</li>');

	// Paragraphs — wrap bare text lines
	html = html.replace(/^(?!<[a-z]).+$/gm, (line) => line.trim() ? `<p>${line}</p>` : '');

	// Clean up empty lines
	html = html.replace(/\n{3,}/g, '\n\n');

	return html;
}

function escapeHTML(str) {
	return String(str)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function sanitizeFileName(name) {
	return name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_');
}

// ─── Embedded PDF Styles ───────────────────────────────────────────────────────

function getPDFStyles() {
	return `
		/* ── Reset & Base ── */
		*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
		html { font-size: 11pt; }
		body { font-family: 'Georgia', 'Times New Roman', serif; color: #1a1a1a; background: #fff; line-height: 1.7; }

		/* ── Cover ── */
		.cover { display: flex; align-items: center; justify-content: center; min-height: 100vh; page-break-after: always; background: linear-gradient(135deg, #0f1117 0%, #1a2035 100%); color: #fff; }
		.cover-inner { text-align: center; padding: 3rem; }
		.cover-icon { font-size: 4rem; margin-bottom: 1.5rem; }
		.cover h1 { font-size: 2.4rem; font-weight: 700; letter-spacing: -0.02em; margin-bottom: 0.5rem; }
		.cover-sub { font-size: 1rem; opacity: 0.6; margin-bottom: 2rem; text-transform: uppercase; letter-spacing: 0.12em; }
		.cover-meta { display: flex; flex-direction: column; gap: 0.4rem; font-size: 0.9rem; opacity: 0.75; }
		.cover-meta strong { color: #a5b4fc; }

		/* ── TOC ── */
		.toc { padding: 3rem 2.5rem; page-break-after: always; max-width: 720px; margin: 0 auto; }
		.toc h1 { font-size: 1.5rem; margin-bottom: 1.5rem; padding-bottom: 0.5rem; border-bottom: 2px solid #e5e7eb; }
		.toc ul { list-style: none; }
		.toc li { display: flex; justify-content: space-between; align-items: baseline; padding: 0.3rem 0; border-bottom: 1px dotted #d1d5db; font-size: 0.92rem; }
		.toc a { color: #1d4ed8; text-decoration: none; font-weight: 500; }
		.toc-path { font-size: 0.75rem; color: #9ca3af; margin-left: 1rem; }

		/* ── Notes ── */
		main { max-width: 720px; margin: 0 auto; padding: 2rem 2.5rem; }
		.note { padding: 2.5rem 0; }
		.page-break { page-break-before: always; }
		.note-title { font-size: 1.8rem; font-weight: 700; color: #111827; margin-bottom: 0.75rem; padding-bottom: 0.5rem; border-bottom: 3px solid #6366f1; }
		.note-meta { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 1.5rem; }
		.meta-item { font-size: 0.75rem; background: #f3f4f6; color: #4b5563; padding: 0.2rem 0.6rem; border-radius: 0.25rem; }

		/* ── Note Body ── */
		.note-body h1 { font-size: 1.4rem; margin: 1.5rem 0 0.5rem; }
		.note-body h2 { font-size: 1.2rem; margin: 1.3rem 0 0.4rem; }
		.note-body h3 { font-size: 1.05rem; margin: 1.1rem 0 0.3rem; }
		.note-body h4, .note-body h5, .note-body h6 { font-size: 1rem; margin: 1rem 0 0.3rem; }
		.note-body p { margin-bottom: 0.85rem; }
		.note-body ul, .note-body ol { margin: 0.5rem 0 0.85rem 1.5rem; }
		.note-body li { margin-bottom: 0.25rem; }
		.note-body blockquote { border-left: 4px solid #6366f1; margin: 1rem 0; padding: 0.5rem 1rem; background: #f5f3ff; color: #4b5563; border-radius: 0 0.25rem 0.25rem 0; }
		.note-body code { background: #f1f5f9; border: 1px solid #e2e8f0; padding: 0.1rem 0.35rem; border-radius: 0.2rem; font-family: 'Courier New', monospace; font-size: 0.88em; }
		.note-body pre { background: #1e293b; color: #e2e8f0; padding: 1rem 1.2rem; border-radius: 0.4rem; overflow-x: auto; margin: 1rem 0; }
		.note-body pre code { background: none; border: none; padding: 0; font-size: 0.85em; color: inherit; }
		.note-body a { color: #4f46e5; }
		.wikilink { color: #7c3aed; font-style: italic; }
		.note-body hr { border: none; border-top: 1px solid #e5e7eb; margin: 1.5rem 0; }
		.note-body strong { font-weight: 700; }
		.note-body em { font-style: italic; }
		.note-body del { text-decoration: line-through; opacity: 0.6; }
		.task { list-style: none; margin-left: 0; }
		.task.done { opacity: 0.7; }

		/* ── Print ── */
		@media print {
			.cover { min-height: 100vh; }
			.page-break { page-break-before: always; }
			.toc { page-break-after: always; }
			a { color: inherit; }
			pre { white-space: pre-wrap; }
		}
	`;
}

module.exports = PDFBundlerPlugin;
