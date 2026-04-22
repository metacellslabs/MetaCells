FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PIP_NO_CACHE_DIR=1
ENV SEARCH_E5_MODEL=intfloat/multilingual-e5-base
ENV SEARCH_MODEL_CACHE_DIR=/app/.cache/search-models

COPY requirements.txt ./

RUN python -m pip install --upgrade pip \
  && python -m pip install -r requirements.txt

COPY main.py ./

EXPOSE 8000

CMD ["python", "-m", "uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
