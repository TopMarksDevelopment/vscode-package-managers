# Locks written against PyPI

Two hand-written `pyproject.toml` files and the locks the tools wrote for them **online, against
PyPI itself**, with the maintainer's approval, on 2026-11-18. They are here for the forms a real
lock gives a package from PyPI, which the scratch locks of `../workspace/` cannot show (those name
an index on this machine). Neither lock was edited.

| File                      | Written by                                                                                                    | When (UTC)           | What it shows                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `uv-pypi/uv.lock`         | uv 0.11.32: `uv lock --no-build --no-python-downloads --keyring-provider disabled`                            | 2026-11-18T17:22:38Z | `source = { registry = "https://pypi.org/simple" }` on every package, files at `files.pythonhosted.org`, and a fork by Python version |
| `poetry-pypi/poetry.lock` | Poetry 2.4.3: `poetry lock --no-interaction`, with `POETRY_VIRTUALENVS_CREATE=false` and the keyring disabled | 2026-11-18T17:22:39Z | No `[package.source]` for a package from PyPI, `lock-version = "2.1"`, `groups`                                                       |

Both are what the design had only read. What each tool asked PyPI for was the tool's own business
(its own User-Agent, the Simple API pages and the metadata of `idna`, `six` and `iniconfig`);
nothing was installed, built or downloaded beyond that.

Do not lock them again without asking: the versions would move and the tests name them.
