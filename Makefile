UUID := touchpad-gesture-macros@gnpaone.github.io
BUNDLE := $(UUID).shell-extension.zip

.PHONY: all build install uninstall clean check test-daemon build-daemon

all: build

build:
	rm -rf $(BUNDLE)
	gnome-extensions pack . \
		--force \
		--extra-source=lib \
		--extra-source=shared \
		--extra-source=prefs

install: build
	gnome-extensions install --force $(BUNDLE)

uninstall:
	gnome-extensions uninstall $(UUID)

check:
	python3 -c "import json; json.load(open('metadata.json')); json.load(open('shared/default.json'))"
	glib-compile-schemas --strict --dry-run schemas/
	@for f in extension.js prefs.js lib/*.js shared/*.js prefs/*.js; do node --check "$$f"; done
	@echo "All metadata, JSON, schema, and JS syntax checks passed."

test-daemon:
	cargo test --bin touchpad-gesture-macros-daemon

build-daemon:
	cargo build --release --bin touchpad-gesture-macros-daemon

clean:
	rm -rf $(BUNDLE) schemas/gschemas.compiled target
