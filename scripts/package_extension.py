"""Build a reproducible extension ZIP for manual review and distribution."""

from pathlib import Path
import zipfile


def main():
    root = Path(__file__).resolve().parents[1]
    output = root / "dist/billy-extension.zip"
    output.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted((root / "extension").rglob("*")):
            if path.is_file() and not path.name.startswith("."):
                entry = zipfile.ZipInfo(
                    path.relative_to(root / "extension").as_posix(), (2026, 1, 1, 0, 0, 0)
                )
                entry.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(entry, path.read_bytes())
    with zipfile.ZipFile(output) as archive:
        assert archive.testzip() is None
        assert "manifest.json" in archive.namelist()
        assert "vendor/Readability.LICENSE.md" in archive.namelist()
    print(output)


if __name__ == "__main__":
    main()
