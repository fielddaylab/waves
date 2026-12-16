# Builds Waves for the Vault CDN into dist/.
# CI (.github/workflows/publish.yml) runs `make build` and publishes dist/ to
# builds.vaultlearninggames.org/fieldday/waves/<branch>/.
#
# NOTE: the old `build: run` target shelled out to `open ./index.html`, which
# cannot work on a CI runner. `build` now produces dist/ like jowilder/lakeland.

OUT := dist
BUNDLE := src/utils/ogdlog.bundle.js

# Repo files that aren't part of the game. jowilder/lakeland use `rsync -a` here;
# this uses tar instead so the build also runs on hosts without rsync installed.
EXCLUDES := --exclude=./.git --exclude=./.github --exclude=./.gitignore --exclude=.DS_Store \
	--exclude=./$(OUT) --exclude=./makefile --exclude=./Makefile --exclude=./readme.md \
	--exclude=./rsync-exclude --exclude=./node_modules --exclude=./test \
	--exclude=./README.md --exclude=./todo \
	--exclude=./package.json --exclude=./package-lock.json

.PHONY: build clean run server bundle test bytes

node_modules:
	npm ci

# Bundles the opengamedata-log-js package (an ES module) into an IIFE that the
# game's plain <script> tags can load.
bundle: node_modules
	npm run build:log

# Checks the bundled logger produces the expected OGD 1.0 request. No network.
test: bundle
	node test/ogdlog.smoke.js

# Measures the OGD 1.0 enrichment cost in real captured POST bytes, baseline
# (OGD1.0 branch head) vs enriched (working tree). Exits non-zero over the 20%
# gate. Needs git history, so it runs from a clone rather than a tarball.
bytes: bundle
	node test/ogdbytes.js

build: bundle
	rm -rf $(OUT) && mkdir -p $(OUT)
	tar -cf - $(EXCLUDES) ./ | tar -xf - -C $(OUT)/
	@echo "Built Waves into $(OUT)/"

clean:
	rm -rf $(OUT) $(BUNDLE)

# Local play: open the game, or serve it at http://localhost:8000
run:
	open ./index.html

server:
	python3 -m http.server 8000

deploy:
	rsync -vrc * tyg@theyardgames.org:/httpdocs/game/waves --exclude-from rsync-exclude

deploy-test:
	rsync -vrc * tyg@theyardgames.org:/httpdocs/game/waves/test --exclude-from rsync-exclude
