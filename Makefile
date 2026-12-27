UUID := touchpad-gesture-macros@gnpaone.github.io
BUNDLE := $(UUID).shell-extension.zip

.PHONY: all build install uninstall clean check test

all: build

build:
	rm -rf $(BUNDLE) helper/__pycache__
	gnome-extensions pack . \
		--force \
		--extra-source=lib \
		--extra-source=shared \
		--extra-source=prefs \
		--extra-source=helper

install: build
	gnome-extensions install --force $(BUNDLE)

uninstall:
	gnome-extensions uninstall $(UUID)

check:
	python3 -c "import json; json.load(open('metadata.json')); json.load(open('shared/default.json'))"
	python3 -m py_compile helper/touchpad_daemon.py helper/gesture_math.py tests/test_daemon.py
	glib-compile-schemas --strict --dry-run schemas/
	@for f in extension.js prefs.js lib/*.js shared/*.js prefs/*.js; do node --check "$$f"; done
	@echo "All syntax, python, json, and schema checks passed."

test:
	python3 -m unittest discover -s tests -v

clean:
	rm -rf $(BUNDLE) schemas/gschemas.compiled helper/__pycache__ tests/__pycache__
