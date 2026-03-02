const esbuild = require('esbuild');
const path = require('path');
const fs = require('fs');

// Plugin: replace path.join(__dirname, '..', 'xxx') → path.join(__dirname, 'xxx')
// so the bundle can find config files in the same directory as bundle.js
const fixDirnamePlugin = {
    name: 'fix-dirname-paths',
    setup(build) {
        build.onLoad({ filter: /src.+\.js$/, namespace: 'file' }, async (args) => {
            let source = await fs.promises.readFile(args.path, 'utf8');
            // Replace path.join(__dirname, '..', 'file') → path.join(__dirname, 'file')
            source = source.replace(
                /path\.join\(__dirname,\s*'\.\.'\s*,\s*/g,
                "path.join(__dirname, "
            );
            return { contents: source, loader: 'js' };
        });
    },
};

// Plugin: copy .node native addons to dist/ and rewrite require paths accordingly
const nativeModulesPlugin = {
    name: 'native-modules',
    setup(build) {
        const collected = [];

        build.onResolve({ filter: /\.node$/ }, (args) => {
            let resolved;
            try {
                resolved = require.resolve(
                    path.isAbsolute(args.path) ? args.path : path.join(args.resolveDir, args.path)
                );
            } catch {
                return { external: true };
            }
            const basename = path.basename(resolved);
            collected.push({ src: resolved, basename });
            // Rewrite to a path relative to the bundle output file
            return { path: './' + basename, external: true };
        });

        build.onEnd(() => {
            const outdir = path.dirname(build.initialOptions.outfile || 'dist/bundle.js');
            fs.mkdirSync(outdir, { recursive: true });
            for (const { src, basename } of collected) {
                const dest = path.join(outdir, basename);
                fs.copyFileSync(src, dest);
                console.log(`  Copied native addon: ${basename} → dist/`);
            }
        });
    },
};

async function build() {
    const outfile = path.join(__dirname, 'dist', 'bundle.js');

    await esbuild.build({
        entryPoints: ['src/server.js'],
        bundle: true,
        platform: 'node',
        target: 'node18',
        outfile,
        // cpu-features is optional in ssh2; keep it external to avoid native build issues
        external: ['cpu-features'],
        plugins: [fixDirnamePlugin, nativeModulesPlugin],
        minify: false,
        sourcemap: false,
        logLevel: 'info',
    });

    console.log('\n✅ Bundle created: dist/bundle.js');
    console.log('\nMinimal deployment (defaults embedded):');
    console.log('  dist/bundle.js   ← only file required');
    console.log('  *.node           ← native addons (auto-copied, if any)');
    console.log('\nOptional overrides (place next to bundle.js):');
    console.log('  config.json       ← overrides embedded default config');
    console.log('  vfs.template.json ← overrides embedded default filesystem template');
    console.log('\nRun with: node bundle.js');
}

build().catch((err) => {
    console.error(err);
    process.exit(1);
});
