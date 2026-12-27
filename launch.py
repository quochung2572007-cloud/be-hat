import os
import socket
import sys
import threading
import time
import webbrowser
from urllib.request import urlopen
import uvicorn


if __name__ == '__main__':
    port = int(os.getenv('BEHAT_PORT', '8769'))
    address = f'http://127.0.0.1:{port}/'
    background = '--background' in sys.argv
    if background:
        os.environ['BEHAT_OPEN_BROWSER'] = '0'
        # A manually started studio may still be serving an active project.
        while True:
            with socket.socket() as probe:
                probe.settimeout(1)
                if probe.connect_ex(('127.0.0.1', port)) != 0:
                    break
            time.sleep(3)
    try:
        with urlopen(address, timeout=1) as response:
            running = 'Bè Hát'.encode() in response.read()
    except OSError:
        running = False
    if running:
        print(f'Be Hat is already running at {address}')
        if os.getenv('BEHAT_OPEN_BROWSER', '1') == '1':
            webbrowser.open(address)
        raise SystemExit(0)
    server = uvicorn.Server(uvicorn.Config('app:app', host='127.0.0.1', port=port,
                                          access_log=False,
                                          log_config=None if background else uvicorn.config.LOGGING_CONFIG))

    def open_tab():
        while not server.started and not server.should_exit:
            time.sleep(.1)
        if server.started:
            webbrowser.open(address)

    if os.getenv('BEHAT_OPEN_BROWSER', '1') == '1':
        threading.Thread(target=open_tab, daemon=True).start()
    server.run()
    if background:
        # Let Task Scheduler restart the studio after an unexpected exit.
        raise SystemExit(1)

