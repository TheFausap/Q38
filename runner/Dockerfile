# syntax=docker/dockerfile:1
#
# Q38's Python runner: the sandbox the model's python_run executes in.
# Built and started by compose.yaml (service python-runner), which gives it no
# network, a read-only root, a 4 GB memory cap and only ./workspace/model.
#
# PyTorch is the CPU build. Leave it out with --build-arg WITH_TORCH=0.

FROM python:3.12-slim

ARG WITH_TORCH=1
RUN set -eux; \
    pip install --no-cache-dir numpy scipy sympy matplotlib transformers; \
    if [ "$WITH_TORCH" = "1" ]; then \
      pip install --no-cache-dir torch --index-url https://download.pytorch.org/whl/cpu; \
    fi

COPY runner.py /opt/runner/runner.py
ENV RUNNER_SOCKET=/run/q38/runner.sock \
    RUNNER_WORK=/work \
    PYTHONDONTWRITEBYTECODE=1

CMD ["python", "-I", "/opt/runner/runner.py"]
