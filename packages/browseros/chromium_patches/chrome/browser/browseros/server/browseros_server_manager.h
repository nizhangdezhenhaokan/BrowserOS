diff --git a/chrome/browser/browseros/server/browseros_server_manager.h b/chrome/browser/browseros/server/browseros_server_manager.h
new file mode 100644
index 0000000000..93dcd2e75e
--- /dev/null
+++ b/chrome/browser/browseros/server/browseros_server_manager.h
@@ -0,0 +1,311 @@
+// Copyright 2024 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#ifndef CHROME_BROWSER_BROWSEROS_SERVER_BROWSEROS_SERVER_MANAGER_H_
+#define CHROME_BROWSER_BROWSEROS_SERVER_BROWSEROS_SERVER_MANAGER_H_
+
+#include <cstdint>
+#include <memory>
+#include <optional>
+#include <set>
+#include <string>
+
+#include "base/files/file.h"
+#include "base/files/file_path.h"
+#include "base/functional/callback.h"
+#include "base/memory/raw_ptr.h"
+#include "base/memory/weak_ptr.h"
+#include "base/no_destructor.h"
+#include "base/process/process.h"
+#include "base/timer/timer.h"
+#include "chrome/browser/browseros/server/browseros_server_config.h"
+#include "chrome/browser/browseros/server/browseros_server_prefs.h"
+#include "chrome/browser/browseros/server/process_controller.h"
+#include "chrome/browser/browseros/server/server_version_store.h"
+
+class PrefChangeRegistrar;
+class PrefService;
+class Profile;
+
+namespace content {
+class BrowserContext;
+class RenderFrameHost;
+class WebContents;
+}
+
+namespace network {
+class SimpleURLLoader;
+}
+
+namespace browseros_server {
+class BrowserOSServerUpdater;
+}
+
+namespace browseros {
+class BrowserOSServerProxy;
+class HealthChecker;
+class NativeProfileBinding;
+class ProcessController;
+class ServerStateStore;
+class ServerUpdater;
+}  // namespace browseros
+
+namespace browseros {
+
+// Manages the selected BrowserOS product server process.
+class BrowserOSServerManager {
+ public:
+  // Production singleton (uses real implementations)
+  static BrowserOSServerManager* GetInstance();
+
+  // 只依据本次启动选项，供启动入口和旧服务偏好门禁共用。
+  static bool UsesNativeHostMode();
+
+  // Test constructor (dependency injection)
+  BrowserOSServerManager(std::unique_ptr<ProcessController> process_controller,
+                         std::unique_ptr<ServerStateStore> state_store,
+                         std::unique_ptr<HealthChecker> health_checker,
+                         std::unique_ptr<ServerUpdater> updater,
+                         PrefService* local_state);
+
+  BrowserOSServerManager(const BrowserOSServerManager&) = delete;
+  BrowserOSServerManager& operator=(const BrowserOSServerManager&) = delete;
+
+  void Start(Profile* startup_profile = nullptr);
+  void Stop();
+  bool IsRunning() const;
+
+  // Returns the stable MCP proxy port (what external clients connect to)
+  int GetMCPPort() const { return ports_.proxy; }
+  int GetProxyPort() const { return ports_.proxy; }
+
+  int GetCDPPort() const { return ports_.cdp; }
+  int GetServerPort() const { return ports_.server; }
+
+  const ServerPorts& GetPorts() const { return ports_; }
+
+  bool IsAllowRemoteInMCP() const { return allow_remote_in_mcp_; }
+
+  void Shutdown();
+
+  // Health check result handler (public for testing)
+  void OnHealthCheckComplete(bool success);
+
+  void SetRunningForTesting(bool running) { is_running_ = running; }
+  void SetPortsForTesting(const ServerPorts& ports) { ports_ = ports; }
+  using PortFinderForTesting =
+      base::RepeatingCallback<int(int, const std::set<int>&, bool)>;
+  void SetPortFinderForTesting(PortFinderForTesting port_finder) {
+    port_finder_for_testing_ = port_finder;
+  }
+  void OnProcessExitedForTesting(int exit_code) { OnProcessExited(exit_code); }
+
+  base::FilePath GetBrowserOSServerExecutablePath() const;
+  base::FilePath GetBrowserOSServerResourcesPath() const;
+
+  using UpdateCompleteCallback = base::OnceCallback<void(bool success)>;
+  void RestartServerForUpdate(UpdateCompleteCallback callback);
+
+  ServerVersionStore& GetVersionStore();
+  base::Version GetRunningVersion() const;
+  void MaybeActivateReadyVersion();
+  void InvalidateDownloadedServer();
+
+#if BUILDFLAG(IS_WIN)
+  // 可信 Chromium 调用者在启动前提供 Profile 以及认证后的主体。
+  bool StartNativeHostForProfile(const base::FilePath& executable,
+                                 Profile& profile,
+                                 NativeHostPrincipal principal,
+                                 bool enable_client_connection = false);
+  using NativeClientConnectionCallback =
+      base::OnceCallback<void(std::optional<base::DictValue>)>;
+  bool RequestNativeClientConnection(content::BrowserContext* profile,
+                                     const std::string& extension_id,
+                                     NativeClientConnectionCallback callback);
+  using NativeWorkspaceCallback = NativeClientConnectionCallback;
+  std::optional<std::string> NativeWorkspaceEpoch(
+      content::BrowserContext* profile) const;
+  bool GrantNativeWorkspace(content::BrowserContext* profile,
+                            const std::string& host_epoch,
+                            const base::FilePath& root,
+                            const std::string& directory_identity,
+                            NativeWorkspaceCallback callback);
+  bool RevokeNativeWorkspace(content::BrowserContext* profile,
+                             const std::string& workspace_id,
+                             NativeWorkspaceCallback callback);
+  bool GrantNativeSnapshot(content::BrowserContext* profile,
+                           content::WebContents* tab,
+                           base::TimeDelta ttl);
+  using NativeBrowserGrantCallback = NativeClientConnectionCallback;
+  bool RequestNativeSnapshotGrant(content::BrowserContext* profile,
+                                  content::WebContents* tab,
+                                  content::RenderFrameHost* requester,
+                                  NativeBrowserGrantCallback callback);
+  void RevokeNativeSnapshot();
+#endif
+
+ private:
+  friend base::NoDestructor<BrowserOSServerManager>;
+
+  BrowserOSServerManager();
+  ~BrowserOSServerManager();
+
+  bool AcquireLock();
+  bool RecoverFromOrphan();
+
+  void LoadPortsFromPrefs();
+  void SetupPrefObservers();
+  void ResolvePortsForStartup();
+  void ApplyCommandLineOverrides();
+  void SavePortsToPrefs();
+  int FindAvailableServerPort(int starting_port,
+                              const std::set<int>& excluded,
+                              bool allow_reuse);
+  void StartCDPServer();
+  void StopCDPServer();
+  void StartProxy();
+  void StopProxy();
+
+  ServerLaunchConfig BuildLaunchConfig();
+
+  void LaunchBrowserOSProcess();
+  void OnProcessLaunched(LaunchResult result);
+#if BUILDFLAG(IS_WIN)
+  class NativeBrowserGateway;
+  bool StartNativeHost(const base::FilePath& executable,
+                       std::unique_ptr<NativeProfileBinding> binding,
+                       bool enable_client_connection = false);
+  void FinishNativeClientConnection(std::optional<base::DictValue> connection);
+  void StartNativeSnapshotProbe(const base::FilePath& executable,
+                                base::TimeTicks deadline);
+  void OnNativeProbeProfileCreated(const base::FilePath& executable,
+                                   Profile* profile);
+  void OnNativeProfileDestroyed();
+  void OnNativeHostReady(uint64_t generation, std::string host_epoch);
+  void OnNativeHostExited(uint64_t generation);
+  void OnNativeGatewayFrame(uint64_t generation,
+                            base::DictValue message,
+                            base::ScopedClosureRunner slot);
+  void SelectNativeSnapshotProbe(uint64_t generation,
+                                 base::TimeTicks deadline);
+#endif
+  void OnVersionsInitialized();
+  void OnVersionStoreStopped();
+  void FinishStop();
+  void ClearRunningInstallation();
+  void OnStartupHealthTimeout(uint64_t generation);
+  void OnRejectedProcessStopped(const base::Version& version);
+  void CompleteUpdate(bool success);
+  void StartUpdater();
+  void OnReadinessChecked(ServerInstallation installation,
+                          uint64_t generation,
+                          std::optional<std::string> response);
+  void ActivateInstallation(const ServerInstallation& installation);
+  void OnReadyVersionActivated(const base::Version& old_version,
+                               const base::Version& new_version,
+                               bool success);
+
+  void TerminateBrowserOSProcess(base::OnceCallback<void()> callback);
+  void OnTerminateProcessComplete(bool killed);
+
+  void RestartBrowserOSProcess();
+  void ContinueRestartAfterTerminate();
+  void ContinueUpdateAfterTerminate();
+
+  void OnProcessExited(int exit_code);
+  void CheckServerHealth();
+  void OnAllowRemoteInMCPChanged();
+  void OnProxyPortChanged();
+  void OnRestartServerRequestedChanged();
+  void CheckProcessStatus();
+
+  base::FilePath GetBrowserOSExecutionDir() const;
+
+  // Background launches retain the controller even if the manager is destroyed.
+  std::shared_ptr<ProcessController> process_controller_;
+  std::unique_ptr<ServerStateStore> state_store_;
+  std::unique_ptr<HealthChecker> health_checker_;
+  std::unique_ptr<BrowserOSServerProxy> server_proxy_;
+
+  raw_ptr<PrefService> local_state_ = nullptr;
+
+  base::File lock_file_;
+  base::Process process_;
+  ServerPorts ports_;
+  int proxy_https_port_ = browseros_server::kDefaultProxyHttpsPort;
+  bool allow_remote_in_mcp_ = false;
+  bool is_running_ = false;
+  bool is_restarting_ = false;
+  bool is_updating_ = false;
+  UpdateCompleteCallback update_complete_callback_;
+  base::OnceClosure termination_callback_;
+
+  // Selection precedes launch; running identity is published only after health.
+  // Ready state remains in the store while activation is deferred or in flight.
+  std::unique_ptr<ServerVersionStore> version_store_;
+  std::optional<ServerInstallation> launched_installation_;
+  std::optional<ServerInstallation> running_installation_;
+  std::optional<ServerInstallation> next_installation_;
+  bool started_ = false;
+  bool stopping_ = false;
+  bool launch_in_progress_ = false;
+  bool termination_in_progress_ = false;
+  bool health_check_in_progress_ = false;
+  bool updater_started_ = false;
+  bool version_io_pending_ = false;
+  uint64_t process_generation_ = 0;
+
+  int consecutive_startup_failures_ = 0;
+  int consecutive_health_failures_ = 0;
+  bool advance_port_on_restart_ = false;
+  base::TimeTicks last_launch_time_;
+
+  base::RepeatingTimer health_check_timer_;
+  base::RepeatingTimer process_check_timer_;
+  base::OneShotTimer startup_health_retry_timer_;
+  base::OneShotTimer startup_health_deadline_timer_;
+  base::RepeatingTimer activation_retry_timer_;
+  std::unique_ptr<network::SimpleURLLoader> readiness_loader_;
+
+  std::unique_ptr<PrefChangeRegistrar> pref_change_registrar_;
+  std::unique_ptr<ServerUpdater> updater_;
+  PortFinderForTesting port_finder_for_testing_;
+
+#if BUILDFLAG(IS_WIN)
+  base::FilePath native_host_executable_;
+  const base::Uuid browser_epoch_ = base::Uuid::GenerateRandomV4();
+  scoped_refptr<NativeHostChannel> native_host_channel_;
+  std::unique_ptr<NativeProfileBinding> native_profile_binding_;
+  std::unique_ptr<NativeBrowserGateway> native_browser_gateway_;
+  base::OneShotTimer native_probe_timer_;
+  bool native_client_connection_enabled_ = false;
+  std::string native_client_host_epoch_;
+  std::string native_client_request_id_;
+  NativeClientConnectionCallback native_client_callback_;
+  base::OneShotTimer native_client_timer_;
+  struct NativeWorkspaceRequest {
+    std::string id;
+    int revision = 0;
+    std::string workspace_id;
+    NativeWorkspaceCallback callback;
+  };
+  bool SendNativeWorkspaceRequest(NativeWorkspaceRequest request,
+                                  base::DictValue params);
+  void OnNativeWorkspaceResponse(const base::DictValue& message);
+  void FinishNativeWorkspaceRequest(std::optional<base::DictValue> result);
+  std::string native_workspace_host_epoch_;
+  int native_workspace_revision_ = 0;
+  std::optional<NativeWorkspaceRequest> native_workspace_request_;
+  base::OneShotTimer native_workspace_timer_;
+#endif
+
+  base::WeakPtrFactory<BrowserOSServerManager> weak_factory_{this};
+  // Launch/termination replies must survive Stop() so their child can be reaped
+  // before the profile lock is released. Other lifecycle replies are cancelled.
+  base::WeakPtrFactory<BrowserOSServerManager> process_weak_factory_{this};
+};
+
+}  // namespace browseros
+
+#endif  // CHROME_BROWSER_BROWSEROS_SERVER_BROWSEROS_SERVER_MANAGER_H_
