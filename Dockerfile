FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.txt ./
RUN python -m pip install --no-cache-dir -r requirements.txt

COPY server.py supabase_services.py index.html legal.html app.js language.js translations-en.js catalog-en.js *.css account-action.html account-action.js migrate_sqlite_to_postgres.py backup_coinbook.py restore_coinbook.py ./
COPY demo.html demo-*.webp ./
RUN mkdir -p /app/coinbook_media && useradd --create-home --uid 10001 coinbook \
    && chown -R coinbook:coinbook /app

USER coinbook
EXPOSE 8000
CMD ["python", "server.py"]
