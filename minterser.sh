cp -r site/home*/. minified/home
find minified/home -type f -name '*.css' -exec lightningcss --minify {} -o {} \;
find minified/home -type f -name '*.js' -not -path '*/lib/*' -exec terser {} -c passes=3,unsafe,pure_getters -m -f comments=false -o {} \;
find minified/home -type f \( -name '*.html' -o -name '*.css' -o \( -name '*.js' -a -not -path '*/lib/*' \) \) -exec sh -c 'minify --html-keep-quotes -o "$1" "$1"||minify -o "$1" "$1"' _ {} \;
rm -rf minified/backend;cp -r site/backend minified/;find minified/backend \( -name __pycache__ -o -name .pytest_cache \) -prune -exec rm -rf {} +
