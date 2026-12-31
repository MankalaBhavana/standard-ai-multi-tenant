"""Samples CPU, memory and database connections every two seconds while a stage runs."""
import threading
import time

import psutil
import psycopg2


class Monitor(threading.Thread):
    def __init__(self, url, prefix, server_pid):
        super().__init__(daemon=True)
        self.conn = psycopg2.connect(host=url.host, port=url.port, user=url.username, password=url.password,
                                     dbname="postgres", application_name="load-monitor")
        self.conn.autocommit = True
        self.prefix, self.server = prefix, psutil.Process(server_pid)
        self.samples, self.stage, self.load_pid, self._stopping = [], "idle", None, threading.Event()
        self._processes = {}

    def cpu(self, processes):
        """CPU percent (100 = one core) and memory in MB of a set of processes, since the previous sample."""
        total_cpu = total_mem = 0.0
        for p in processes:
            try:
                p = self._processes.setdefault(p.pid, p)
                total_cpu += p.cpu_percent(None)
                total_mem += p.memory_info().rss / 1048576
            except psutil.Error:
                pass
        return round(total_cpu, 1), round(total_mem)

    def run(self):
        psutil.cpu_percent(None)
        cur = self.conn.cursor()
        while not self._stopping.wait(2):
            postgres = [p for p in psutil.process_iter(["name"]) if (p.info["name"] or "").lower().startswith("postgres")]
            server_cpu, server_mem = self.cpu([self.server])
            pg_cpu, pg_mem = self.cpu(postgres)  # shared memory is counted once per process, so this over-states
            load_cpu, _ = self.cpu([psutil.Process(self.load_pid)]) if self.load_pid and psutil.pid_exists(self.load_pid) else (0, 0)
            cur.execute("""
                SELECT count(*) FILTER (WHERE starts_with(datname, %(p)s)),
                       count(*) FILTER (WHERE starts_with(datname, %(p)s) AND state = 'active'),
                       count(*) FILTER (WHERE starts_with(datname, %(p)s) AND state LIKE 'idle in transaction%%'),
                       count(*) FILTER (WHERE starts_with(datname, %(p)s) AND wait_event_type = 'Lock'),
                       count(*) FILTER (WHERE backend_type = 'client backend'),
                       COALESCE(max(EXTRACT(EPOCH FROM now() - query_start)) FILTER (WHERE starts_with(datname, %(p)s) AND state = 'active'), 0)
                FROM pg_stat_activity""", {"p": self.prefix})
            conns, active, idle_tx, locked, all_conns, longest = cur.fetchone()
            self.samples.append({
                "time": time.strftime("%H:%M:%S"), "stage": self.stage, "system_cpu": psutil.cpu_percent(None),
                "system_mem": psutil.virtual_memory().percent, "server_cpu": server_cpu, "server_mem_mb": server_mem,
                "server_threads": self.server.num_threads(), "postgres_cpu": pg_cpu, "postgres_mem_mb": pg_mem,
                "locust_cpu": load_cpu, "db_conns": conns, "db_active": active, "db_idle_in_tx": idle_tx,
                "db_lock_waits": locked, "db_conns_whole_server": all_conns, "longest_query_s": round(float(longest), 2)})

    def stop(self):
        self._stopping.set()
        self.join(timeout=10)
        self.conn.close()
