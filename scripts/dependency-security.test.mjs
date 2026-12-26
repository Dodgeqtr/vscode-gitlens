import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import webpack from 'webpack';
import HtmlWebpackPlugin from 'html-webpack-plugin';
import CspHtmlPlugin from 'csp-html-webpack-plugin';

const require = createRequire(import.meta.url);

async function fixture(t) {
	const dir = await mkdtemp(path.join(tmpdir(), 'gitlens-dependency-test-'));
	t.after(() => rm(dir, { recursive: true, force: true }));
	return dir;
}

function compile(config) {
	return new Promise((resolve, reject) => {
		const compiler = webpack(config);
		compiler.run((error, stats) => {
			compiler.close(closeError => {
				if (error || closeError) {
					reject(error ?? closeError);
				} else {
					resolve(stats);
				}
			});
		});
	});
}

test('actual Mocha parallel worker serialization handles successes and failures', async t => {
	const dir = await fixture(t);
	const cliRequire = createRequire(require.resolve('@vscode/test-cli'));
	const mochaRequire = createRequire(cliRequire.resolve('mocha'));
	const mochaPackage = mochaRequire.resolve('mocha/package.json');
	const bin = path.join(path.dirname(mochaPackage), 'bin', 'mocha.js');
	const good1 = path.join(dir, 'good1.cjs');
	const good2 = path.join(dir, 'good2.cjs');
	const bad = path.join(dir, 'bad.cjs');
	await writeFile(good1, "describe('worker A',()=>it('passes',()=>require('node:assert/strict').equal(1,1)));");
	await writeFile(good2, "describe('worker B',()=>it('passes',()=>require('node:assert/strict').equal(2,2)));");
	await writeFile(
		bad,
		"describe('worker C',()=>it('intentional negative',()=>require('node:assert/strict').equal(1,2)));",
	);
	const run = files =>
		spawnSync(
			process.execPath,
			[bin, '--parallel', '--jobs', '2', '--reporter', 'json', '--no-config', '--timeout', '5000', ...files],
			{
				cwd: dir,
				encoding: 'utf8',
				timeout: 20000,
			},
		);
	const positive = run([good1, good2]);
	assert.equal(positive.status, 0, positive.stderr);
	assert.equal(JSON.parse(positive.stdout).stats.passes, 2);
	const negative = run([good1, bad]);
	assert.notEqual(negative.status, 0);
	assert.equal(JSON.parse(negative.stdout).stats.failures, 1);
});

test('HTML/CSS DOM and CSP generation preserve the production policy', async t => {
	const dir = await fixture(t);
	const cheerio = require('cheerio');
	const $ = cheerio.load('<main><section class="fixture"><p data-x="a">safe</p></section></main>');
	assert.equal($('section.fixture > p[data-x="a"]').text(), 'safe');
	// Overlapping roots must not duplicate leaf results or lose traversal order.
	assert.equal($('main, section.fixture').find('p').length, 1);
	assert.deepEqual(
		$('main, section.fixture')
			.find('section, p')
			.map((_, el) => el.tagName)
			.get(),
		['section', 'p'],
	);
	assert.match($.html(), /data-x="a"/);
	assert.throws(() => $('section['));
	// Node 22.12's mixed CJS/ESM loader requires sequential module evaluation here.
	const { optimize } = await import('svgo');
	const svg = optimize(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.a{fill:red}</style><path class="a" d="M0 0H10V10Z"/></svg>',
	);
	assert.match(svg.data, /<svg\b/);
	assert.match(svg.data, /<path\b/);
	await writeFile(path.join(dir, 'fixture.html'), '<section class="fixture">safe</section>');
	await writeFile(path.join(dir, 'entry.js'), "import html from './fixture.html'; console.log(html);");
	const csp = new CspHtmlPlugin(
		{ 'default-src': "'none'", 'script-src': ["'nonce-#{cspNonce}'"], 'style-src': ["'nonce-#{cspNonce}'"] },
		{
			enabled: true,
			hashingMethod: 'sha256',
			hashEnabled: { 'script-src': true, 'style-src': true },
			nonceEnabled: { 'script-src': true, 'style-src': true },
		},
	);
	csp.createNonce = () => '#{cspNonce}';
	const config = {
		mode: 'production',
		context: dir,
		entry: './entry.js',
		output: { path: path.join(dir, 'dist'), filename: 'bundle.js' },
		module: { rules: [{ test: /\.html$/, use: require.resolve('html-loader') }] },
		plugins: [
			new HtmlWebpackPlugin({
				templateContent:
					'<!doctype html><html><head><style>.fixture{color:red}</style></head><body><script>console.log("fixture")</script></body></html>',
			}),
			csp,
		],
	};
	const stats = await compile(config);
	assert.equal(stats.hasErrors(), false, stats.toString({ all: false, errors: true }));
	const markup = await readFile(path.join(dir, 'dist', 'index.html'), 'utf8');
	const parsed = cheerio.load(markup);
	const policy = parsed('meta[http-equiv="Content-Security-Policy"]').attr('content');
	assert.ok(policy?.includes("default-src 'none'"));
	assert.ok(policy?.includes("'nonce-#{cspNonce}'"));
	assert.ok(!policy?.includes("'unsafe-eval'"));
	assert.ok(parsed('script[nonce="#{cspNonce}"]').length > 0);
	// Error formatting travels through html-webpack-plugin's pretty-error/DOM dependencies.
	const htmlRequire = createRequire(require.resolve('html-webpack-plugin'));
	const PrettyError = htmlRequire('pretty-error');
	assert.match(new PrettyError().render(new Error('synthetic template diagnostic')), /synthetic template diagnostic/);
});

test('actual parser and test CLI minimatch instances preserve normal glob matching', () => {
	const cliRequire = createRequire(require.resolve('@vscode/test-cli'));
	const globRequire = createRequire(cliRequire.resolve('glob'));
	const parserRequire = createRequire(require.resolve('@typescript-eslint/parser'));
	const estreeRequire = createRequire(parserRequire.resolve('@typescript-eslint/typescript-estree'));
	for (const from of [cliRequire, globRequire, estreeRequire]) {
		const { minimatch } = from('minimatch');
		assert.equal(minimatch('src/graph/file.ts', 'src/**/*.ts'), true);
		assert.equal(minimatch('src/graph/file.js', 'src/**/*.ts'), false);
	}
});

test('real import-x rule preserves allow/forbid matching with safe globs in ESM and CJS', async t => {
	const { Linter } = require('eslint');
	const esm = (await import('eslint-plugin-import-x')).default;
	const cjs = require('eslint-plugin-import-x');
	const dir = await fixture(t);
	await mkdir(path.join(dir, 'public'));
	await mkdir(path.join(dir, 'private'));
	await mkdir(path.join(dir, '.private'));
	for (const file of ['entry.js', 'public/module.js', 'private/secret.js', '.private/secret.js']) {
		await writeFile(path.join(dir, file), 'export {};');
	}
	for (const plugin of [esm, cjs.default ?? cjs]) {
		const linter = new Linter({ cwd: dir });
		const check = (target, options) =>
			linter.verify(
				'import ' + JSON.stringify(target) + ';',
				[
					{
						files: ['**/*.js'],
						plugins: { 'import-x': plugin },
						rules: { 'import-x/no-internal-modules': ['error', options] },
					},
				],
				{ filename: path.join(dir, 'entry.js') },
			);
		const expectViolation = (target, options) => {
			const messages = check(target, options);
			assert.equal(messages.length, 1, JSON.stringify(messages));
			assert.equal(messages[0].ruleId, 'import-x/no-internal-modules');
		};
		const expectAllowed = (target, options) => assert.deepEqual(check(target, options), []);
		expectViolation('./private/secret.js', { forbid: ['**/private/**'] });
		expectAllowed('./public/module.js', { forbid: ['**/private/**'] });
		expectViolation('./private/secret.js', { allow: ['**/public/**'] });
		expectAllowed('./public/module.js', { allow: ['**/public/**'] });
		expectViolation('./.private/secret.js', { forbid: ['**/.private/**'] });
		expectAllowed('./.private/secret.js', { forbid: ['**/private/**'] });
		expectViolation('./private/secret.js', { forbid: ['!**/public/**'] });
		expectAllowed('./public/module.js', { forbid: ['!**/public/**'] });
		expectViolation('./private\\secret.js', { forbid: ['**/private/**'] });
		expectAllowed('./public/module.js', { forbid: ['['] });
	}
});

test('Koa delimiter validation and actual test-web static listener reject malformed Host', async t => {
	const webRoot = path.dirname(require.resolve('@vscode/test-web/package.json'));
	const webRequire = createRequire(path.join(webRoot, 'out/server/app.js'));
	const Koa = webRequire('koa');
	const koa = new Koa();
	const context = host => koa.createContext({ headers: { host }, url: '/', method: 'GET', socket: {} }, {});
	for (const host of ['localhost', 'localhost:3000', '127.0.0.1:3000', '[::1]:3000', 'test.invalid'])
		assert.equal(context(host).request.host, host);
	for (const delimiter of ['/', '\\', '?', '#', ' ']) {
		const ctx = context('test.invalid' + delimiter + 'invalid');
		assert.equal(ctx.request.host, '');
		assert.equal(ctx.request.hostname, '');
	}
	const proxy = new Koa({ proxy: true });
	const forwarded = host =>
		proxy.createContext(
			{ headers: { host: 'localhost', 'x-forwarded-host': host }, url: '/', method: 'GET', socket: {} },
			{},
		);
	assert.equal(forwarded('test.invalid:3000').request.host, 'test.invalid:3000');
	assert.equal(forwarded('test.invalid/invalid').request.host, '');
	const dir = await fixture(t);
	await writeFile(path.join(dir, 'fixture.txt'), 'synthetic');
	const createApp = webRequire('./app.js').default;
	const app = await createApp({ build: { type: 'static', location: dir }, printServerLog: false });
	// Use the real application listener on ephemeral loopback, never an external service.
	const { request } = await import('node:http');
	const server = app.listen(0, '127.0.0.1');
	t.after(() => new Promise(resolve => server.close(resolve)));
	await new Promise((resolve, reject) => {
		server.once('listening', resolve);
		server.once('error', reject);
	});
	const get = (host, forwardedHost) =>
		new Promise((resolve, reject) => {
			const req = request(
				{
					hostname: '127.0.0.1',
					port: server.address().port,
					path: '/static/build/fixture.txt',
					headers: { Host: host, ...(forwardedHost ? { 'X-Forwarded-Host': forwardedHost } : {}) },
				},
				res => {
					let body = '';
					res.setEncoding('utf8');
					res.on('data', chunk => (body += chunk));
					res.on('end', () => resolve({ status: res.statusCode, body }));
				},
			);
			req.on('error', reject);
			req.end();
		});
	for (const host of ['localhost', 'localhost:3000', '127.0.0.1:3000', '[::1]:3000', 'dev.test.invalid']) {
		assert.deepEqual(await get(host), { status: 200, body: 'synthetic' });
	}
	// The actual test-web application has proxy disabled; forwarded headers do not override Host.
	assert.equal(app.proxy, false);
	assert.deepEqual(await get('localhost:3000', 'test.invalid/invalid'), { status: 200, body: 'synthetic' });
	for (const delimiter of ['/', '\\', '?', '#', '@', ','])
		assert.equal((await get('test.invalid' + delimiter + 'invalid')).status, 400);
	for (const host of ['localhost:99999', 'user:pass@localhost', '[::zz]:3000', '[::1', '[::1]:99999']) {
		assert.equal((await get(host)).status, 400);
	}
});
