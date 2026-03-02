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

// Plugin: stub out .node native addons AND optional native packages as empty modules.
// ssh2's sshcrypto.node and cpu-features are both loaded inside try/catch with
// pure-JS fallbacks, so stubbing them keeps the bundle a true single file that
// runs on any platform (Linux / Windows / macOS) with Node.js 18+.
const stubNativeModulesPlugin = {
    name: 'stub-native-modules',
    setup(build) {
        // Stub .node binary addons
        build.onResolve({ filter: /\.node$/ }, (args) => ({
            path: args.path,
            namespace: 'stub-native',
        }));
        // Stub cpu-features (optional, try/catch in ssh2/constants.js)
        build.onResolve({ filter: /^cpu-features$/ }, () => ({
            path: 'cpu-features',
            namespace: 'stub-native',
        }));
        build.onLoad({ filter: /.*/, namespace: 'stub-native' }, () => ({
            // Return a callable no-op so require('cpu-features')() doesn't throw
            contents: 'module.exports = function(){ return {}; };',
            loader: 'js',
        }));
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
        plugins: [fixDirnamePlugin, stubNativeModulesPlugin],
        minify: false,
        sourcemap: false,
        logLevel: 'info',
    });

    console.log('\n✅ Bundle created: dist/bundle.js');
    console.log('\nMinimal deployment (single file):');
    console.log('  dist/bundle.js   ← only file required');
    console.log('\nOptional overrides (place next to bundle.js):');
    console.log('  config.json       ← overrides embedded default config');
    console.log('  vfs.template.json ← overrides embedded default filesystem template');
    console.log('\nRun with: node bundle.js');
}

build().catch((err) => {
    console.error(err);
    process.exit(1);
});
