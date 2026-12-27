FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 \
    BEHAT_CACHE=/data BEHAT_ORIGIN=https://localhost
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && pip check
COPY . ./
RUN python setup_model.py && python check.py && mkdir /data && chown 10001:10001 /data
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health',timeout=3)"
CMD ["python","-m","uvicorn","app:app","--host","0.0.0.0","--port","8000","--workers","1","--no-access-log","--proxy-headers","--forwarded-allow-ips","172.29.95.2","--limit-concurrency","96","--timeout-graceful-shutdown","20"]
