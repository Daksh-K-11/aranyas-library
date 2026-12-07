"""Database safety tools.

    python scripts/db_tools.py backup [--db NAME]
        Export every collection (documents + index definitions) to
        backups/<db>-<timestamp>/ as Extended JSON. Read-only on the database.

    python scripts/db_tools.py clone SOURCE TARGET [--yes]
        Copy every collection and its indexes from database SOURCE to TARGET
        (on the same cluster), replacing TARGET. For trying migrations on a
        staging copy. Refuses to write to SOURCE or to a database named
        like production ("library") unless --yes is given.

Run from the backend folder with the project's venv.
"""
import asyncio
import json
import os
import sys
from datetime import datetime, timezone

from bson import json_util

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from motor.motor_asyncio import AsyncIOMotorClient  # noqa: E402

from app.core.config import DB_NAME, MONGO_URI  # noqa: E402

BACKUP_ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "backups")


async def backup(db_name: str) -> str:
    client = AsyncIOMotorClient(MONGO_URI, tz_aware=True)
    db = client[db_name]
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    out_dir = os.path.join(BACKUP_ROOT, f"{db_name}-{stamp}")
    os.makedirs(out_dir, exist_ok=True)
    summary = {}
    for name in sorted(await db.list_collection_names()):
        docs = [d async for d in db[name].find({})]
        indexes = await db[name].index_information()
        with open(os.path.join(out_dir, f"{name}.json"), "w", encoding="utf-8") as f:
            f.write(json_util.dumps({"collection": name, "indexes": indexes, "documents": docs},
                                    json_options=json_util.CANONICAL_JSON_OPTIONS))
        summary[name] = len(docs)
    with open(os.path.join(out_dir, "_summary.json"), "w", encoding="utf-8") as f:
        json.dump({"db": db_name, "created_at": stamp, "counts": summary}, f, indent=2)
    print(f"Backed up {db_name} to {out_dir}")
    for k, v in summary.items():
        print(f"  {k}: {v}")
    return out_dir


async def clone(source: str, target: str) -> None:
    client = AsyncIOMotorClient(MONGO_URI, tz_aware=True)
    src, dst = client[source], client[target]
    await client.drop_database(target)
    for name in sorted(await src.list_collection_names()):
        docs = [d async for d in src[name].find({})]
        if docs:
            for i in range(0, len(docs), 500):
                await dst[name].insert_many(docs[i : i + 500], ordered=False)
        else:
            await dst.create_collection(name)
        for idx_name, info in (await src[name].index_information()).items():
            if idx_name == "_id_":
                continue
            opts = {k: v for k, v in info.items() if k not in ("key", "v", "ns")}
            await dst[name].create_index(info["key"], name=idx_name, **opts)
        print(f"  {name}: {len(docs)} docs")
    print(f"Cloned {source} -> {target}")


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = {a for a in sys.argv[1:] if a.startswith("--")}
    if not args:
        sys.exit(__doc__)
    if args[0] == "backup":
        db_name = DB_NAME
        for a in sys.argv[1:]:
            if a.startswith("--db="):
                db_name = a.split("=", 1)[1]
        asyncio.run(backup(db_name))
    elif args[0] == "clone" and len(args) == 3:
        source, target = args[1], args[2]
        if source == target:
            sys.exit("SOURCE and TARGET must differ")
        if target == "library" and "--yes" not in flags:
            sys.exit("Refusing to overwrite a database named 'library' without --yes")
        asyncio.run(clone(source, target))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
