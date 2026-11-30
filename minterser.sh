cp -r site/home*/. minified/home
find minified/home -type f -name '*.css' -exec lightningcss --minify {} -o {} \;
# CHANGED: skip lib/ (vendored, already-minified bundles; terser's mangler + `unsafe` breaks smgen.min.js)
find minified/home -type f -name '*.js' -not -path '*/lib/*' -exec terser {} -c passes=3,unsafe,pure_getters -m -f comments=false -o {} \;
# CHANGED: same exclusion for the tdewolff pass on .js (html/css still minified everywhere)
find minified/home -type f \( -name '*.html' -o -name '*.css' -o \( -name '*.js' -a -not -path '*/lib/*' \) \) -exec sh -c 'minify --html-keep-quotes -o "$1" "$1"||minify -o "$1" "$1"' _ {} \;
rm -rf minified/backend;cp -r site/backend minified/;find minified/backend \( -name __pycache__ -o -name .pytest_cache \) -prune -exec rm -rf {} +
