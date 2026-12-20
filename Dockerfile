FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libreoffice-writer poppler-utils tesseract-ocr fonts-crosextra-carlito fonts-liberation && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app.py engine.py pilot.py page_editor.py telegram_payments.py gmail_monitor.py ./
COPY static ./static
COPY samples ./samples
RUN useradd --uid 10001 --create-home mailagent && mkdir /data && chown mailagent:mailagent /data
USER mailagent
ENV PYTHONUNBUFFERED=1 MAILAGENT_DATA=/data
CMD ["python", "app.py"]
