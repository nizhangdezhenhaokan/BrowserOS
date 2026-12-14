diff --git a/chrome/browser/browseros/server/browseros_server_manager.cc b/chrome/browser/browseros/server/browseros_server_manager.cc
new file mode 100644
index 0000000000..1de98460f0
--- /dev/null
+++ b/chrome/browser/browseros/server/browseros_server_manager.cc
@@ -0,0 +1,2340 @@
+// Copyright 2024 The Chromium Authors
+// Use of this source code is governed by a BSD-style license that can be
+// found in the LICENSE file.
+
+#include "chrome/browser/browseros/server/browseros_server_manager.h"
+
+#include <cmath>
+#include <limits>
+#include <optional>
+#include <set>
+#include <utility>
+
+#include "base/check.h"
+#include "base/command_line.h"
+#include "base/files/file_path.h"
+#include "base/files/file_util.h"
+#include "base/functional/callback_helpers.h"
+#include "base/json/json_reader.h"
+#include "base/logging.h"
+#include "base/path_service.h"
+#include "base/rand_util.h"
+#include "base/strings/string_number_conversions.h"
+#include "base/strings/string_util.h"
+#include "base/system/sys_info.h"
+#include "base/task/thread_pool.h"
+#include "base/threading/thread_restrictions.h"
+#include "build/build_config.h"
+#include "chrome/browser/browser_process.h"
+#include "chrome/browser/browseros/core/browseros_switches.h"
+#include "chrome/browser/browseros/metrics/browseros_metrics.h"
+#include "chrome/browser/browseros/server/browseros_server_config.h"
+#include "chrome/browser/browseros/server/browseros_server_constants.h"
+#include "chrome/browser/browseros/server/browseros_server_prefs.h"
+#include "chrome/browser/browseros/server/browseros_server_proxy.h"
+#include "chrome/browser/browseros/server/browseros_server_updater.h"
+#include "chrome/browser/browseros/server/browseros_server_utils.h"
+#include "chrome/browser/browseros/server/health_checker.h"
+#include "chrome/browser/browseros/server/health_checker_impl.h"
+#include "chrome/browser/browseros/server/process_controller.h"
+#include "chrome/browser/browseros/server/process_controller_impl.h"
+#include "chrome/browser/browseros/server/server_state_store.h"
+#include "chrome/browser/browseros/server/server_state_store_impl.h"
+#include "chrome/browser/browseros/server/server_updater.h"
+#include "chrome/browser/net/system_network_context_manager.h"
+#include "chrome/common/chrome_paths.h"
+#include "components/prefs/pref_change_registrar.h"
+#include "components/prefs/pref_service.h"
+#include "components/version_info/version_info.h"
+#include "content/public/browser/browser_thread.h"
+#include "content/public/browser/devtools_agent_host.h"
+#include "content/public/browser/devtools_socket_factory.h"
+#include "content/public/common/content_switches.h"
+#include "net/base/address_family.h"
+#include "net/base/ip_address.h"
+#include "net/base/ip_endpoint.h"
+#include "net/base/net_errors.h"
+#include "net/base/port_util.h"
+#include "net/log/net_log_source.h"
+#include "net/socket/tcp_server_socket.h"
+#include "net/socket/tcp_socket.h"
+#include "net/traffic_annotation/network_traffic_annotation.h"
+#include "services/network/public/cpp/resource_request.h"
+#include "services/network/public/cpp/simple_url_loader.h"
+
+#if BUILDFLAG(IS_WIN)
+#include "base/task/single_thread_task_runner.h"
+#include "base/unguessable_token.h"
+#include "chrome/browser/browseros/core/browseros_constants.h"
+#include "chrome/browser/browseros/server/native_profile_binding.h"
+#include "chrome/browser/profiles/profile.h"
+#include "chrome/browser/profiles/profile_manager.h"
+#include "content/public/browser/browser_context.h"
+#include "content/public/browser/render_frame_host.h"
+#include "content/public/browser/weak_document_ptr.h"
+#include "content/public/browser/web_contents.h"
+#include "content/public/browser/web_contents_observer.h"
+#include "ui/accessibility/ax_enum_util.h"
+#include "ui/accessibility/ax_mode.h"
+#include "ui/accessibility/ax_tree_update.h"
+#endif
+
+#if BUILDFLAG(IS_POSIX)
+#include <errno.h>
+#include <signal.h>
+#endif
+
+namespace {
+
+// A launch reply may be discarded after the browser's UI loop has stopped.
+// Keep child ownership in the reply itself until the manager adopts it, rather
+// than relying on a callback (or another UI task) to clean up a cancelled
+// launch.
+struct PendingServerLaunch {
+  browseros::LaunchResult result;
+
+  ~PendingServerLaunch() {
+    if (!result.process.IsValid()) {
+      return;
+    }
+#if BUILDFLAG(IS_WIN)
+    if (result.native_channel) {
+      // 回调被丢弃时仍关闭父端，给刚启动的 Host 留出 EOF 收尾路径。
+      result.native_channel.reset();
+      return;
+    }
+#endif
+#if BUILDFLAG(IS_POSIX)
+    kill(result.process.Pid(), SIGKILL);
+#else
+    result.process.Terminate(-1, false);
+#endif
+    int exit_code = 0;
+    result.process.WaitForExitWithTimeout(base::TimeDelta(), &exit_code);
+  }
+};
+
+constexpr int kBackLog = 10;
+
+constexpr base::TimeDelta kHealthCheckInterval = base::Seconds(30);
+constexpr base::TimeDelta kProcessCheckInterval = base::Seconds(5);
+constexpr base::TimeDelta kActivationRetryInterval = base::Seconds(30);
+constexpr base::TimeDelta kStartupHealthRetryInterval = base::Seconds(1);
+
+net::NetworkTrafficAnnotationTag GetStatusTrafficAnnotation() {
+  return net::DefineNetworkTrafficAnnotation("browseros_server_status", R"(
+    semantics {
+      sender: "BrowserOS Server Manager"
+      description:
+        "Checks whether the local server is idle before activating a prepared "
+        "update. Deferred updates are retried without another download."
+      trigger: "When a prepared update exists, then every 30 seconds until idle."
+      data: "No user data sent, just an HTTP GET to localhost."
+      destination: LOCAL
+    }
+    policy {
+      cookies_allowed: NO
+      setting: "Disabled when the managed server is disabled."
+      policy_exception_justification:
+        "Internal coordination to avoid interrupting active server requests."
+    })");
+}
+
+constexpr base::TimeDelta kStartupGracePeriod = base::Seconds(30);
+constexpr int kMaxStartupFailures = 3;
+constexpr int kMaxConsecutiveHealthCheckFailures = 2;
+
+constexpr int kExitCodeSuccess = 0;
+constexpr int kExitCodePortConflict = 2;
+
+int GetPortOverrideFromCommandLine(base::CommandLine* command_line,
+                                   const char* switch_name,
+                                   const char* port_name) {
+  if (!command_line->HasSwitch(switch_name)) {
+    return 0;
+  }
+
+  std::string port_str = command_line->GetSwitchValueASCII(switch_name);
+  int port = 0;
+
+  if (!base::StringToInt(port_str, &port) || !net::IsPortValid(port) ||
+      port <= 0) {
+    LOG(WARNING) << "browseros: Invalid " << port_name
+                 << " specified on command line: " << port_str
+                 << " (must be 1-65535)";
+    return 0;
+  }
+
+  if (net::IsWellKnownPort(port)) {
+    LOG(WARNING) << "browseros: " << port_name << " " << port
+                 << " is well-known (0-1023) and may require elevated "
+                    "privileges";
+  }
+  if (!net::IsPortAllowedForScheme(port, "http")) {
+    LOG(WARNING) << "browseros: " << port_name << " " << port
+                 << " is restricted by Chromium (may interfere with system "
+                    "services)";
+  }
+
+  LOG(INFO) << "browseros: " << port_name
+            << " overridden via command line: " << port;
+  return port;
+}
+
+class CDPServerSocketFactory : public content::DevToolsSocketFactory {
+ public:
+  explicit CDPServerSocketFactory(uint16_t port) : port_(port) {}
+
+  CDPServerSocketFactory(const CDPServerSocketFactory&) = delete;
+  CDPServerSocketFactory& operator=(const CDPServerSocketFactory&) = delete;
+
+ private:
+  std::unique_ptr<net::ServerSocket> CreateLocalHostServerSocket(int port) {
+    std::unique_ptr<net::ServerSocket> socket(
+        new net::TCPServerSocket(nullptr, net::NetLogSource()));
+    if (socket->ListenWithAddressAndPort("127.0.0.1", port, kBackLog) ==
+        net::OK) {
+      return socket;
+    }
+    if (socket->ListenWithAddressAndPort("::1", port, kBackLog) == net::OK) {
+      return socket;
+    }
+    return nullptr;
+  }
+
+  std::unique_ptr<net::ServerSocket> CreateForHttpServer() override {
+    return CreateLocalHostServerSocket(port_);
+  }
+
+  std::unique_ptr<net::ServerSocket> CreateForTethering(
+      std::string* name) override {
+    return nullptr;
+  }
+
+  uint16_t port_;
+};
+
+}  // namespace
+
+namespace browseros {
+
+#if BUILDFLAG(IS_WIN)
+namespace {
+
+constexpr char kSnapshotProbeUrl[] = "harness-native-snapshot-probe-url";
+constexpr char kSnapshotProbeAction[] = "harness-native-snapshot-probe-action";
+constexpr char kNativeClientConnectionProbe[] = "harness-native-client-connection";
+constexpr size_t kSnapshotMaxBytes = 8 * 1024;
+constexpr size_t kSnapshotMaxNodes = 256;
+
+// 仅编译 Host 验收探针提供固定主体。产品调用方显式注入自己的可信主体。
+NativeHostPrincipal SnapshotProbePrincipal() {
+  return {"integration-profile", "integration-subject"};
+}
+
+GURL SnapshotProbeUrl() {
+  const auto* command = base::CommandLine::ForCurrentProcess();
+  const GURL url(command->GetSwitchValueASCII(kSnapshotProbeUrl));
+  return url.SchemeIsHTTPOrHTTPS() && url.host() == "127.0.0.1" ? url : GURL();
+}
+
+content::WebContents* FindSnapshotProbeTab(const GURL& url) {
+  content::WebContents* selected = nullptr;
+  for (const auto& target : content::DevToolsAgentHost::GetOrCreateAll()) {
+    auto* tab = target->GetWebContents();
+    if (!tab || tab->GetLastCommittedURL() != url ||
+        tab->GetBrowserContext()->GetPath().BaseName().value() !=
+            FILE_PATH_LITERAL("Default")) {
+      continue;
+    }
+    if (selected && selected != tab) {
+      return nullptr;
+    }
+    selected = tab;
+  }
+  return selected;
+}
+
+bool ValidGatewayIdentity(const std::string& id) {
+  return !id.empty() && id.size() <= 256;
+}
+
+base::DictValue GatewayNotification(const char* method, base::DictValue params) {
+  return base::DictValue()
+      .Set("jsonrpc", "2.0")
+      .Set("method", method)
+      .Set("params", std::move(params));
+}
+
+}  // namespace
+
+// 只在 UI 序列接触 Profile、WebContents 和原 AX 操作。
+class BrowserOSServerManager::NativeBrowserGateway
+    : public content::WebContentsObserver {
+ public:
+  NativeBrowserGateway(scoped_refptr<NativeHostChannel> channel,
+                       const NativeProfileBinding& binding,
+                       std::string host_epoch)
+      : channel_(std::move(channel)),
+        principal_(binding.principal()),
+        profile_token_(binding.token()),
+        host_epoch_(std::move(host_epoch)) {}
+
+  bool Grant(content::WebContents& tab,
+             base::TimeDelta ttl,
+             content::RenderFrameHost* requester = nullptr,
+             NativeBrowserGrantCallback callback = {}) {
+    if (!channel_->GatewayReady() || pending_grant_ || tab.IsBeingDestroyed() ||
+        !ttl.is_positive() || ttl > base::Minutes(1)) {
+      return false;
+    }
+    auto* frame = tab.GetPrimaryMainFrame();
+    if (!frame || !frame->IsRenderFrameLive() ||
+        !frame->GetLastCommittedURL().is_valid()) {
+      return false;
+    }
+    Revoke();
+    grant_id_ = base::Uuid::GenerateRandomV4().AsLowercaseString();
+    document_ = frame->GetWeakDocumentPtr();
+    expires_at_ = base::Time::Now() + ttl;
+    expires_ticks_ = base::TimeTicks::Now() + ttl;
+    expiry_.Start(FROM_HERE, ttl, this, &NativeBrowserGateway::Revoke);
+    Observe(&tab);
+    auto frame_message = GatewayNotification(
+        "native/browser.grant",
+        base::DictValue()
+            .Set("grantId", grant_id_)
+            .Set("profileId", principal_.profile_id)
+            .Set("subjectId", principal_.subject_id)
+            .Set("expiresAt", static_cast<double>(
+                                  expires_at_.InMillisecondsSinceUnixEpoch())));
+    std::string request_id;
+    if (callback) {
+      request_id = "browser:grant:" + grant_id_;
+      frame_message.Set("id", request_id);
+    }
+    if (!Send(std::move(frame_message))) {
+      Revoke();
+      return false;
+    }
+    if (callback) {
+      // 发送后只等本次回执，超时撤回原授予并丢弃迟到回执。
+      pending_grant_.emplace(PendingGrant{
+          std::move(request_id), requester->GetWeakDocumentPtr(),
+          std::move(callback)});
+      grant_timer_.Start(FROM_HERE, base::Seconds(3), this,
+                         &NativeBrowserGateway::Revoke);
+    }
+    return true;
+  }
+
+  void ReceiveGrantReceipt(const base::DictValue& message) {
+    const auto* id = message.FindString("id");
+    if (!pending_grant_ || !id || *id != pending_grant_->request_id) {
+      return;
+    }
+    const auto* result = message.FindDict("result");
+    const auto* epoch = result ? result->FindString("hostEpoch") : nullptr;
+    const auto* grant_id = result ? result->FindString("grantId") : nullptr;
+    const auto expires_at =
+        result ? result->FindDouble("expiresAt") : std::nullopt;
+    if (message.size() != 3 || !result || result->size() != 3 || !epoch ||
+        *epoch != host_epoch_ || !grant_id || !Current(*grant_id) ||
+        expires_at != static_cast<double>(
+                          expires_at_.InMillisecondsSinceUnixEpoch()) ||
+        !pending_grant_->requester.AsRenderFrameHostIfValid()) {
+      Revoke();
+      return;
+    }
+    FinishGrant(base::DictValue()
+                    .Set("grantId", *grant_id)
+                    .Set("expiresAt", *expires_at));
+  }
+
+  void Revoke() {
+    if (grant_id_.empty()) {
+      return;
+    }
+    expiry_.Stop();
+    Observe(nullptr);
+    document_ = {};
+    seen_.clear();
+    if (base::CommandLine::ForCurrentProcess()->HasSwitch(kSnapshotProbeUrl)) {
+      LOG(INFO) << "browseros: Harness Native AX grant revoked";
+    }
+    Send(GatewayNotification("native/browser.revoke",
+                             base::DictValue().Set(
+                                 "grantId", std::exchange(grant_id_, {}))));
+    FinishGrant(std::nullopt);
+  }
+
+  void PrimaryPageChanged(content::Page& page) override { Revoke(); }
+  void WebContentsDestroyed() override { Revoke(); }
+
+  // 返回是否进入原操作，供隔离的实进程验收驱动在途竞态。
+  bool Receive(const base::DictValue& message) {
+    const auto* method = message.FindString("method");
+    const auto* params = message.FindDict("params");
+    const auto* grant_id = params ? params->FindString("grantId") : nullptr;
+    const auto* invocation = params ? params->FindString("invocationId") : nullptr;
+    if (!method || !grant_id || !base::Uuid::ParseLowercase(*grant_id).is_valid() ||
+        !invocation || !ValidGatewayIdentity(*invocation)) {
+      channel_->CloseInput();
+      return false;
+    }
+    if (*method == "native/browser.cancel") {
+      if (message.size() != 3 || params->size() != 2) {
+        channel_->CloseInput();
+      } else if (in_flight_ && in_flight_->grant_id == *grant_id &&
+                 in_flight_->invocation == *invocation) {
+        in_flight_->cancelled = true;
+      }
+      return false;
+    }
+    const auto* id = message.FindString("id");
+    const auto* profile_id = params->FindString("profileId");
+    const auto deadline = params->FindDouble("deadlineAt");
+    const auto max_bytes = params->FindInt("maxBytes");
+    if (message.size() != 4 || params->size() != 5 || !id ||
+        *id != "host:" + *invocation || !profile_id ||
+        !ValidGatewayIdentity(*profile_id) || !deadline || *deadline <= 0 ||
+        *deadline > 9007199254740991.0 || std::floor(*deadline) != *deadline ||
+        !max_bytes || *max_bytes <= 0 ||
+        *max_bytes > static_cast<int>(kSnapshotMaxBytes)) {
+      channel_->CloseInput();
+      return false;
+    }
+    const auto deadline_at = base::Time::FromMillisecondsSinceUnixEpoch(*deadline);
+    const auto remaining = deadline_at - base::Time::Now();
+    Operation operation{*grant_id, *invocation, deadline_at,
+                        static_cast<size_t>(*max_bytes)};
+    if (in_flight_ || !Current(*grant_id) ||
+        *profile_id != principal_.profile_id ||
+        !remaining.is_positive() || deadline_at > expires_at_ ||
+        seen_.size() >= 64 || !seen_.insert(*invocation).second) {
+      Reply(operation, "denied");
+      return false;
+    }
+    in_flight_ = std::move(operation);
+    web_contents()->RequestAXTreeSnapshot(
+        base::BindOnce(&NativeBrowserGateway::SnapshotCaptured,
+                       weak_factory_.GetWeakPtr()),
+        ui::kAXModeWebContentsOnly, kSnapshotMaxNodes + 1,
+        std::min(remaining, base::Seconds(2)),
+        content::WebContents::AXTreeSnapshotPolicy::kPrimaryMainFrameOnly);
+    Send(GatewayNotification("native/browser.entered", Evidence(*in_flight_)));
+    return true;
+  }
+
+ private:
+  struct Operation {
+    std::string grant_id;
+    std::string invocation;
+    base::Time deadline_at;
+    size_t max_bytes;
+    bool cancelled = false;
+  };
+
+  struct PendingGrant {
+    std::string request_id;
+    content::WeakDocumentPtr requester;
+    NativeBrowserGrantCallback callback;
+  };
+
+  void FinishGrant(std::optional<base::DictValue> result) {
+    grant_timer_.Stop();
+    if (pending_grant_) {
+      auto callback = std::move(pending_grant_->callback);
+      pending_grant_.reset();
+      std::move(callback).Run(std::move(result));
+    }
+  }
+
+  bool Current(const std::string& grant_id) const {
+    auto* frame = document_.AsRenderFrameHostIfValid();
+    return channel_->GatewayReady() && frame && web_contents() &&
+           web_contents()->GetBrowserContext()->UniqueToken() ==
+               profile_token_ &&
+           web_contents()->GetPrimaryMainFrame() == frame &&
+           frame->IsRenderFrameLive() && grant_id == grant_id_ &&
+           base::Time::Now() < expires_at_ &&
+           base::TimeTicks::Now() < expires_ticks_;
+  }
+
+  bool Send(base::DictValue frame) {
+    if (channel_->SendGatewayFrame(std::move(frame))) {
+      return true;
+    }
+    channel_->CloseInput();
+    return false;
+  }
+
+  static base::DictValue Evidence(const Operation& operation) {
+    return base::DictValue().Set("grantId", operation.grant_id)
+                            .Set("invocationId", operation.invocation);
+  }
+
+  void Reply(const Operation& operation, const char* status,
+             const char* outcome = nullptr, std::string text = {}) {
+    auto result = Evidence(operation).Set("status", status);
+    if (outcome) {
+      result.Set("outcome", outcome);
+    }
+    if (!text.empty()) {
+      result.Set("text", std::move(text));
+    }
+    Send(base::DictValue().Set("jsonrpc", "2.0")
+                          .Set("id", "host:" + operation.invocation)
+                          .Set("result", std::move(result)));
+  }
+
+  void SnapshotCaptured(ui::AXTreeUpdate& update) {
+    // 回调即使同步到达，也先把确实发出的进入回执排入单写入者。
+    base::SingleThreadTaskRunner::GetCurrentDefault()->PostTask(
+        FROM_HERE,
+        base::BindOnce(&NativeBrowserGateway::OnSnapshot,
+                       weak_factory_.GetWeakPtr(), std::move(update)));
+  }
+
+  void OnSnapshot(ui::AXTreeUpdate update) {
+    auto operation = std::move(*in_flight_);
+    in_flight_.reset();
+    if (!channel_->GatewayReady()) {
+      return;
+    }
+    // 在真正 callback 退出时再次核对文档和授予，只提取 AX role/name。
+    if (operation.cancelled) {
+      Reply(operation, "exited", "cancelled");
+      return;
+    }
+    if (!Current(operation.grant_id) || base::Time::Now() >= operation.deadline_at) {
+      Reply(operation, "exited", "stale");
+      return;
+    }
+    if (update.nodes.empty() || update.nodes.size() > kSnapshotMaxNodes) {
+      Reply(operation, "exited", update.nodes.empty() ? "unavailable" : "limit");
+      return;
+    }
+    std::string text;
+    for (const auto& node : update.nodes) {
+      const std::string_view role = ui::ToString(node.role);
+      const auto& name = node.GetStringAttribute(ax::mojom::StringAttribute::kName);
+      if (role.size() + name.size() + 2 > operation.max_bytes - text.size()) {
+        Reply(operation, "exited", "limit");
+        return;
+      }
+      text.append(role).append(" ").append(name).append("\n");
+    }
+    Reply(operation, "exited", "ok", std::move(text));
+  }
+
+  const scoped_refptr<NativeHostChannel> channel_;
+  const NativeHostPrincipal principal_;
+  const base::UnguessableToken profile_token_;
+  const std::string host_epoch_;
+  std::string grant_id_;
+  content::WeakDocumentPtr document_;
+  base::Time expires_at_;
+  base::TimeTicks expires_ticks_;
+  base::OneShotTimer expiry_;
+  base::OneShotTimer grant_timer_;
+  std::optional<PendingGrant> pending_grant_;
+  std::set<std::string> seen_;
+  std::optional<Operation> in_flight_;
+  base::WeakPtrFactory<NativeBrowserGateway> weak_factory_{this};
+};
+#endif
+
+// static
+BrowserOSServerManager* BrowserOSServerManager::GetInstance() {
+  static base::NoDestructor<BrowserOSServerManager> instance;
+  return instance.get();
+}
+
+BrowserOSServerManager::BrowserOSServerManager()
+    : process_controller_(std::make_unique<ProcessControllerImpl>()),
+      state_store_(std::make_unique<ServerStateStoreImpl>()),
+      health_checker_(std::make_unique<HealthCheckerImpl>()),
+      local_state_(g_browser_process ? g_browser_process->local_state()
+                                     : nullptr) {}
+
+BrowserOSServerManager::BrowserOSServerManager(
+    std::unique_ptr<ProcessController> process_controller,
+    std::unique_ptr<ServerStateStore> state_store,
+    std::unique_ptr<HealthChecker> health_checker,
+    std::unique_ptr<ServerUpdater> updater,
+    PrefService* local_state)
+    : process_controller_(std::move(process_controller)),
+      state_store_(std::move(state_store)),
+      health_checker_(std::move(health_checker)),
+      local_state_(local_state),
+      updater_(std::move(updater)) {}
+
+BrowserOSServerManager::~BrowserOSServerManager() {
+  Shutdown();
+}
+
+bool BrowserOSServerManager::AcquireLock() {
+  base::ScopedAllowBlocking allow_blocking;
+
+  base::FilePath exec_dir = GetBrowserOSExecutionDir();
+  if (exec_dir.empty()) {
+    LOG(ERROR) << "browseros: Failed to resolve execution directory for lock";
+    return false;
+  }
+
+  base::FilePath lock_path = exec_dir.Append(FILE_PATH_LITERAL("server.lock"));
+
+  lock_file_ =
+      base::File(lock_path, base::File::FLAG_OPEN_ALWAYS |
+                                base::File::FLAG_READ | base::File::FLAG_WRITE);
+
+  if (!lock_file_.IsValid()) {
+    LOG(ERROR) << "browseros: Failed to open lock file: " << lock_path;
+    return false;
+  }
+
+  base::File::Error lock_error =
+      lock_file_.Lock(base::File::LockMode::kExclusive);
+  if (lock_error != base::File::FILE_OK) {
+    LOG(INFO) << "browseros: Server already running in another Chrome process "
+              << "(lock file: " << lock_path << ")";
+    lock_file_.Close();
+    return false;
+  }
+
+  LOG(INFO) << "browseros: Acquired exclusive lock on " << lock_path;
+  return true;
+}
+
+bool BrowserOSServerManager::RecoverFromOrphan() {
+  base::ScopedAllowBlocking allow_blocking;
+
+  std::optional<server_utils::ServerState> state = state_store_->Read();
+  if (!state) {
+    LOG(INFO) << "browseros: No orphan state file found";
+    return false;
+  }
+
+  LOG(INFO) << "browseros: Found state file - PID: " << state->pid
+            << ", creation_time: " << state->creation_time;
+
+  if (!server_utils::ProcessExists(state->pid)) {
+    LOG(INFO) << "browseros: Process " << state->pid << " no longer exists";
+    state_store_->Delete();
+    return false;
+  }
+
+  std::optional<int64_t> actual_creation_time =
+      server_utils::GetProcessCreationTime(state->pid);
+  if (!actual_creation_time) {
+    LOG(WARNING) << "browseros: Could not get creation time for PID "
+                 << state->pid;
+    state_store_->Delete();
+    return false;
+  }
+
+  if (*actual_creation_time != state->creation_time) {
+    LOG(INFO) << "browseros: PID " << state->pid << " was reused "
+              << "(expected creation_time: " << state->creation_time
+              << ", actual: " << *actual_creation_time << ")";
+    state_store_->Delete();
+    return false;
+  }
+
+  LOG(INFO) << "browseros: Killing orphan server (PID: " << state->pid << ")";
+  constexpr base::TimeDelta kGracefulTimeout = base::Seconds(2);
+  bool killed = server_utils::KillProcess(state->pid, kGracefulTimeout);
+
+  if (killed) {
+    LOG(INFO) << "browseros: Orphan server killed successfully";
+  } else {
+    LOG(WARNING)
+        << "browseros: Failed to kill orphan server, proceeding anyway";
+  }
+
+  state_store_->Delete();
+  return killed;
+}
+
+void BrowserOSServerManager::LoadPortsFromPrefs() {
+  if (!local_state_) {
+    ports_.cdp = browseros_server::kDefaultCDPPort;
+    ports_.proxy = browseros_server::kDefaultProxyPort;
+    ports_.server = browseros_server::kDefaultServerPort;
+    proxy_https_port_ = browseros_server::kDefaultProxyHttpsPort;
+    allow_remote_in_mcp_ = false;
+    return;
+  }
+
+  ports_.cdp = local_state_->GetInteger(browseros_server::kCDPServerPort);
+  if (ports_.cdp <= 0) {
+    ports_.cdp = browseros_server::kDefaultCDPPort;
+  }
+
+  // Migration: read old kMCPServerPort into proxy if kProxyPort not yet set
+  int proxy_port = local_state_->GetInteger(browseros_server::kProxyPort);
+  if (proxy_port <= 0) {
+    int old_mcp = local_state_->GetInteger(browseros_server::kMCPServerPort);
+    if (old_mcp > 0) {
+      proxy_port = old_mcp;
+      LOG(INFO) << "browseros: Migrated old MCP port " << old_mcp
+                << " to proxy port";
+    } else {
+      proxy_port = browseros_server::kDefaultProxyPort;
+    }
+  }
+  ports_.proxy = proxy_port;
+
+  proxy_https_port_ =
+      local_state_->GetInteger(browseros_server::kProxyHttpsPort);
+  if (proxy_https_port_ <= 0) {
+    proxy_https_port_ = browseros_server::kDefaultProxyHttpsPort;
+  }
+
+  ports_.server = local_state_->GetInteger(browseros_server::kServerPort);
+  if (ports_.server <= 0) {
+    ports_.server = browseros_server::kDefaultServerPort;
+  }
+
+  allow_remote_in_mcp_ =
+      local_state_->GetBoolean(browseros_server::kAllowRemoteInMCP);
+
+  LOG(INFO) << "browseros: Loaded ports from prefs - " << ports_.DebugString();
+}
+
+void BrowserOSServerManager::SetupPrefObservers() {
+  if (!local_state_ || pref_change_registrar_) {
+    return;
+  }
+
+  pref_change_registrar_ = std::make_unique<PrefChangeRegistrar>();
+  pref_change_registrar_->Init(local_state_);
+  pref_change_registrar_->Add(
+      browseros_server::kAllowRemoteInMCP,
+      base::BindRepeating(&BrowserOSServerManager::OnAllowRemoteInMCPChanged,
+                          base::Unretained(this)));
+  pref_change_registrar_->Add(
+      browseros_server::kRestartServerRequested,
+      base::BindRepeating(
+          &BrowserOSServerManager::OnRestartServerRequestedChanged,
+          base::Unretained(this)));
+  pref_change_registrar_->Add(
+      browseros_server::kProxyPort,
+      base::BindRepeating(&BrowserOSServerManager::OnProxyPortChanged,
+                          base::Unretained(this)));
+}
+
+void BrowserOSServerManager::ResolvePortsForStartup() {
+  base::CommandLine* command_line = base::CommandLine::ForCurrentProcess();
+  std::set<int> assigned_ports;
+
+  // Skip FindAvailablePort for CLI-overridden ports; trust the developer.
+  bool cdp_fixed = command_line->HasSwitch(browseros::kCDPPort);
+  bool proxy_fixed = command_line->HasSwitch(browseros::kProxyPort);
+  bool server_fixed = command_line->HasSwitch(browseros::kServerPort);
+
+  if (cdp_fixed) {
+    assigned_ports.insert(ports_.cdp);
+  } else {
+    ports_.cdp = server_utils::FindAvailablePort(ports_.cdp, assigned_ports);
+    assigned_ports.insert(ports_.cdp);
+  }
+
+  if (proxy_fixed) {
+    assigned_ports.insert(ports_.proxy);
+  } else {
+    ports_.proxy = server_utils::FindAvailablePort(ports_.proxy, assigned_ports,
+                                                   /*allow_reuse=*/true);
+    assigned_ports.insert(ports_.proxy);
+  }
+
+  if (server_fixed) {
+    assigned_ports.insert(ports_.server);
+  } else {
+    ports_.server = server_utils::FindAvailablePort(
+        browseros_server::kDefaultServerPort, assigned_ports);
+    assigned_ports.insert(ports_.server);
+  }
+
+  proxy_https_port_ = FindAvailableServerPort(proxy_https_port_, assigned_ports,
+                                              /*allow_reuse=*/true);
+  assigned_ports.insert(proxy_https_port_);
+
+  LOG(INFO) << "browseros: Resolved ports for startup - "
+            << ports_.DebugString();
+}
+
+void BrowserOSServerManager::ApplyCommandLineOverrides() {
+  base::CommandLine* command_line = base::CommandLine::ForCurrentProcess();
+
+  int cdp_override = GetPortOverrideFromCommandLine(
+      command_line, browseros::kCDPPort, "CDP port");
+  if (cdp_override > 0) {
+    ports_.cdp = cdp_override;
+  }
+
+  int proxy_override = GetPortOverrideFromCommandLine(
+      command_line, browseros::kProxyPort, "proxy port");
+  if (proxy_override > 0) {
+    ports_.proxy = proxy_override;
+  }
+
+  int server_override = GetPortOverrideFromCommandLine(
+      command_line, browseros::kServerPort, "server port");
+  if (server_override > 0) {
+    ports_.server = server_override;
+  }
+
+  LOG(INFO) << "browseros: Final ports after CLI overrides - "
+            << ports_.DebugString();
+}
+
+void BrowserOSServerManager::SavePortsToPrefs() {
+  if (!local_state_) {
+    LOG(WARNING)
+        << "browseros: SavePortsToPrefs - no prefs available, skipping save";
+    return;
+  }
+
+  local_state_->SetInteger(browseros_server::kCDPServerPort, ports_.cdp);
+  local_state_->SetInteger(browseros_server::kProxyPort, ports_.proxy);
+  local_state_->SetInteger(browseros_server::kProxyHttpsPort,
+                           proxy_https_port_);
+  local_state_->SetInteger(browseros_server::kServerPort, ports_.server);
+
+  // DEPRECATED: keep mcp_port in sync with server port for backward compat
+  local_state_->SetInteger(browseros_server::kMCPServerPort, ports_.server);
+
+  LOG(INFO) << "browseros: Saving to prefs - " << ports_.DebugString();
+}
+
+int BrowserOSServerManager::FindAvailableServerPort(
+    int starting_port,
+    const std::set<int>& excluded,
+    bool allow_reuse) {
+  if (port_finder_for_testing_) {
+    return port_finder_for_testing_.Run(starting_port, excluded, allow_reuse);
+  }
+
+  return server_utils::FindAvailablePort(starting_port, excluded, allow_reuse);
+}
+
+bool BrowserOSServerManager::UsesNativeHostMode() {
+#if BUILDFLAG(IS_WIN)
+  const auto* command = base::CommandLine::ForCurrentProcess();
+  return command->HasSwitch(kHarnessNativeHost) &&
+         !command->HasSwitch(kDisableServer);
+#else
+  return false;
+#endif
+}
+
+void BrowserOSServerManager::Start(Profile* startup_profile) {
+  if (started_ || stopping_ || is_running_) {
+    LOG(INFO) << "browseros: " << GetManagedServerDescriptor().log_name
+              << " already running";
+    return;
+  }
+
+#if BUILDFLAG(IS_WIN)
+  if (UsesNativeHostMode()) {
+    const auto* native_command = base::CommandLine::ForCurrentProcess();
+    auto executable = native_command->GetSwitchValuePath(kHarnessNativeHost);
+    if (!executable.IsAbsolute()) {
+      LOG(ERROR) << "browseros: Harness Native Host requires an absolute path";
+      return;
+    }
+    if (native_command->HasSwitch(kHarnessNativeBrowserGateway)) {
+      if (native_command->HasSwitch(kSnapshotProbeUrl)) {
+        if (SnapshotProbeUrl().is_valid() && !native_probe_timer_.IsRunning()) {
+          StartNativeSnapshotProbe(executable,
+                                   base::TimeTicks::Now() + base::Seconds(15));
+        }
+        return;
+      }
+      if (!startup_profile) {
+        return;
+      }
+      auto principal =
+          NativeProfileBinding::ResolveStartupPrincipal(*startup_profile);
+      if (!principal) {
+        LOG(ERROR)
+            << "browseros: Harness Native Host requires a valid startup Profile";
+        return;
+      }
+      // 等待 Profile 偏好写回；启动取消或原 Profile 销毁后不拉起 Host。
+      startup_profile->GetPrefs()->CommitPendingWrite(base::BindOnce(
+          [](base::WeakPtr<BrowserOSServerManager> manager,
+             base::WeakPtr<Profile> profile, const base::FilePath& executable,
+             NativeHostPrincipal principal) {
+            if (manager && profile) {
+              manager->StartNativeHostForProfile(executable, *profile,
+                                                 std::move(principal), true);
+            }
+          },
+          weak_factory_.GetWeakPtr(), startup_profile->GetWeakPtr(),
+          executable, std::move(*principal)));
+    } else {
+      StartNativeHost(executable, nullptr);
+    }
+    return;
+  }
+#endif
+
+  // Phase 1: Determine and resolve ports.
+  // Resolve runs unconditionally (even with --disable-server) so that
+  // CLI overrides are validated and persisted correctly.
+  LoadPortsFromPrefs();
+  SetupPrefObservers();
+  ApplyCommandLineOverrides();
+  ResolvePortsForStartup();
+  SavePortsToPrefs();
+
+  base::CommandLine* command_line = base::CommandLine::ForCurrentProcess();
+
+  // Phase 2: Bind CDP to the resolved port.
+  // Must happen AFTER resolution, otherwise FindAvailablePort detects our
+  // own CDP binding as "port in use" and reassigns to a different port,
+  // causing the sidecar to connect to a port where nothing listens.
+  if (!command_line->HasSwitch(::switches::kRemoteDebuggingPort)) {
+    StartCDPServer();
+  } else {
+    LOG(WARNING) << "browseros: Skipping managed CDP server - "
+                 << "--remote-debugging-port takes precedence";
+  }
+
+  if (command_line->HasSwitch(browseros::kDisableServer)) {
+    LOG(INFO) << "browseros: Managed server disabled via command line";
+    return;
+  }
+
+  // Phase 3: Sidecar lifecycle - lock, recover orphans, launch.
+  if (!AcquireLock()) {
+    return;
+  }
+
+  RecoverFromOrphan();
+
+  LOG(INFO) << "browseros: Starting " << GetManagedServerDescriptor().log_name;
+
+  started_ = true;
+  StartProxy();
+  ServerInstallation bundled;
+  bundled.executable = GetBrowserOSServerExecutablePath();
+  bundled.resources = GetBrowserOSServerResourcesPath();
+  version_store_ = std::make_unique<ServerVersionStore>(
+      GetBrowserOSExecutionDir(), std::move(bundled),
+      GetManagedServerDescriptor());
+  // The browser UI and proxy can start immediately. Only the sidecar launch
+  // waits for local discovery; network polling is not involved in this choice.
+  version_store_->Initialize(
+      base::BindOnce(&BrowserOSServerManager::OnVersionsInitialized,
+                     weak_factory_.GetWeakPtr()));
+}
+
+void BrowserOSServerManager::OnVersionsInitialized() {
+  if (!started_) {
+    return;
+  }
+  activation_retry_timer_.Start(
+      FROM_HERE, kActivationRetryInterval, this,
+      &BrowserOSServerManager::MaybeActivateReadyVersion);
+  LaunchBrowserOSProcess();
+}
+
+void BrowserOSServerManager::Stop() {
+#if BUILDFLAG(IS_WIN)
+  native_probe_timer_.Stop();
+  if (!started_ && !stopping_ && !launch_in_progress_) {
+    weak_factory_.InvalidateWeakPtrs();
+  }
+#endif
+  if (stopping_ || (!started_ && !is_running_ && !launch_in_progress_)) {
+    return;
+  }
+  started_ = false;
+  stopping_ = true;
+#if BUILDFLAG(IS_WIN)
+  native_client_host_epoch_.clear();
+  FinishNativeClientConnection(std::nullopt);
+  native_workspace_host_epoch_.clear();
+  native_workspace_revision_ = 0;
+  FinishNativeWorkspaceRequest(std::nullopt);
+  RevokeNativeSnapshot();
+#endif
+  weak_factory_.InvalidateWeakPtrs();
+  health_check_timer_.Stop();
+  process_check_timer_.Stop();
+  startup_health_retry_timer_.Stop();
+  startup_health_deadline_timer_.Stop();
+  activation_retry_timer_.Stop();
+  readiness_loader_.reset();
+  ClearRunningInstallation();
+
+  if (updater_) {
+    updater_->Stop();
+    updater_.reset();
+  }
+  updater_started_ = false;
+  version_io_pending_ = version_store_ != nullptr;
+  if (version_store_) {
+    version_store_->Shutdown(
+        base::BindOnce(&BrowserOSServerManager::OnVersionStoreStopped,
+                       process_weak_factory_.GetWeakPtr()));
+  }
+  next_installation_.reset();
+  StopProxy();
+  CompleteUpdate(false);
+
+  // An in-flight launch still owns a child-creation task. Its reply will stop
+  // that child before releasing the profile lock, rather than orphaning it.
+  if (!launch_in_progress_) {
+    TerminateBrowserOSProcess(
+        base::BindOnce(&BrowserOSServerManager::FinishStop,
+                       process_weak_factory_.GetWeakPtr()));
+  }
+}
+
+void BrowserOSServerManager::FinishStop() {
+  if (!stopping_ || launch_in_progress_ || termination_in_progress_ ||
+      version_io_pending_ || process_.IsValid()) {
+    return;
+  }
+  launched_installation_.reset();
+#if BUILDFLAG(IS_WIN)
+  native_host_executable_.clear();
+  native_profile_binding_.reset();
+#endif
+  is_restarting_ = false;
+  {
+    base::ScopedAllowBlocking allow_blocking;
+    state_store_->Delete();
+    if (lock_file_.IsValid()) {
+      lock_file_.Unlock();
+      lock_file_.Close();
+    }
+  }
+  stopping_ = false;
+  LOG(INFO) << "browseros: Managed server stopped; released profile lock";
+}
+
+void BrowserOSServerManager::OnVersionStoreStopped() {
+  version_store_.reset();
+  version_io_pending_ = false;
+  FinishStop();
+}
+
+void BrowserOSServerManager::ClearRunningInstallation() {
+  is_running_ = false;
+  running_installation_.reset();
+  if (local_state_) {
+    local_state_->SetString(browseros_server::kServerVersion, std::string());
+  }
+}
+
+bool BrowserOSServerManager::IsRunning() const {
+  return is_running_ && process_.IsValid();
+}
+
+void BrowserOSServerManager::Shutdown() {
+  Stop();
+}
+
+void BrowserOSServerManager::StartCDPServer() {
+  LOG(INFO) << "browseros: Starting CDP server on port " << ports_.cdp;
+
+  content::DevToolsAgentHost::StartRemoteDebuggingServer(
+      std::make_unique<CDPServerSocketFactory>(ports_.cdp), base::FilePath(),
+      base::FilePath());
+
+  // Note: StartRemoteDebuggingServer binds on the IO thread asynchronously.
+  // A synchronous port check here would race with the IO-thread bind and
+  // produce false failures. The port was validated as available by
+  // ResolvePortsForStartup() immediately before this call.
+  LOG(INFO) << "browseros: CDP WebSocket server requested at ws://127.0.0.1:"
+            << ports_.cdp;
+}
+
+void BrowserOSServerManager::StopCDPServer() {
+  if (ports_.cdp == 0) {
+    return;
+  }
+
+  LOG(INFO) << "browseros: Stopping CDP server";
+  content::DevToolsAgentHost::StopRemoteDebuggingServer();
+  ports_.cdp = 0;
+}
+
+void BrowserOSServerManager::StartProxy() {
+  server_proxy_ = std::make_unique<BrowserOSServerProxy>();
+
+  content::GetIOThreadTaskRunner({})->PostTask(
+      FROM_HERE, base::BindOnce(
+                     [](BrowserOSServerProxy* proxy, int http_port,
+                        int https_port, bool allow_remote) {
+                       if (!proxy->Start(http_port, https_port)) {
+                         LOG(ERROR)
+                             << "browseros: Failed to start MCP proxy on port "
+                             << http_port;
+                         return;
+                       }
+                       proxy->SetAllowRemote(allow_remote);
+                     },
+                     server_proxy_.get(), ports_.proxy, proxy_https_port_,
+                     allow_remote_in_mcp_));
+}
+
+void BrowserOSServerManager::StopProxy() {
+  if (server_proxy_) {
+    content::GetIOThreadTaskRunner({})->PostTask(
+        FROM_HERE, base::BindOnce(
+                       [](std::unique_ptr<BrowserOSServerProxy> proxy) {
+                         proxy->Stop();
+                         // proxy destroyed on IO thread
+                       },
+                       std::move(server_proxy_)));
+  }
+}
+
+ServerLaunchConfig BrowserOSServerManager::BuildLaunchConfig() {
+  ServerLaunchConfig config;
+#if BUILDFLAG(IS_WIN)
+  if (!native_host_executable_.empty()) {
+    config.log_name = "Harness Native Host";
+    config.paths.execution = native_profile_binding_
+                                 ? native_profile_binding_->execution_dir()
+                                 : GetBrowserOSExecutionDir();
+    if (native_profile_binding_) {
+      config.native_principal = native_profile_binding_->principal();
+      if (native_client_connection_enabled_) {
+        config.native_client_extension_id = kAgentExtensionId;
+      }
+    }
+    config.native_host = native_host_executable_;
+    config.browser_epoch = browser_epoch_;
+    return config;
+  }
+#endif
+  const ManagedServerDescriptor& descriptor = GetManagedServerDescriptor();
+
+  config.log_name = std::string(descriptor.log_name);
+  config.config_file_name =
+      base::FilePath::StringType(descriptor.config_file_name);
+  config.health_path = std::string(descriptor.health_path);
+  config.enable_updater = descriptor.enable_updater;
+
+  config.paths.fallback_exe = GetBrowserOSServerExecutablePath();
+  config.paths.fallback_resources = GetBrowserOSServerResourcesPath();
+  config.paths.execution = GetBrowserOSExecutionDir();
+
+  // Capture one installation for this process. Never resolve executable and
+  // resources independently or relabel this process when ready state changes.
+  if (version_store_ && version_store_->initialized()) {
+    launched_installation_ = next_installation_.has_value()
+                                 ? *next_installation_
+                                 : version_store_->GetBestAvailable();
+    next_installation_.reset();
+    config.paths.exe = launched_installation_->executable;
+    config.paths.resources = launched_installation_->resources;
+  } else {
+    config.paths.exe = config.paths.fallback_exe;
+    config.paths.resources = config.paths.fallback_resources;
+  }
+
+  config.ports = ports_;
+
+  config.identity.browseros_version =
+      std::string(version_info::GetBrowserOSVersionNumber());
+  config.identity.chromium_version =
+      std::string(version_info::GetVersionNumber());
+
+  config.allow_remote_in_mcp = allow_remote_in_mcp_;
+
+  return config;
+}
+
+void BrowserOSServerManager::LaunchBrowserOSProcess() {
+  if (!started_ || launch_in_progress_ || termination_in_progress_) {
+    return;
+  }
+  ServerLaunchConfig config = BuildLaunchConfig();
+  if (config.paths.execution.empty()) {
+    LOG(ERROR) << "browseros: Failed to resolve execution directory";
+    Stop();
+    return;
+  }
+
+  LOG(INFO) << "browseros: Launching " << config.log_name << " - "
+            << config.DebugString();
+  if (launched_installation_ && launched_installation_->version.IsValid()) {
+    LOG(INFO) << "browseros: Selected "
+              << (launched_installation_->downloaded ? "downloaded" : "bundled")
+              << " server " << launched_installation_->version.GetString();
+  }
+  launch_in_progress_ = true;
+  ++process_generation_;
+  health_check_in_progress_ = false;
+  ClearRunningInstallation();
+  auto controller = process_controller_;
+  base::ThreadPool::PostTaskAndReplyWithResult(
+      FROM_HERE, {base::MayBlock(), base::TaskPriority::USER_BLOCKING},
+      base::BindOnce(
+          [](std::shared_ptr<ProcessController> controller,
+             ServerLaunchConfig config) {
+            auto pending = std::make_unique<PendingServerLaunch>();
+            pending->result = controller->Launch(config);
+            return pending;
+          },
+          controller, config),
+      base::BindOnce(
+          [](base::WeakPtr<BrowserOSServerManager> manager,
+             std::unique_ptr<PendingServerLaunch> pending) {
+            if (manager) {
+              manager->OnProcessLaunched(std::move(pending->result));
+            }
+          },
+          process_weak_factory_.GetWeakPtr()));
+}
+
+void BrowserOSServerManager::OnProcessLaunched(LaunchResult result) {
+  launch_in_progress_ = false;
+  process_ = std::move(result.process);
+#if BUILDFLAG(IS_WIN)
+  if (!native_host_executable_.empty()) {
+    native_host_channel_ = std::move(result.native_channel);
+    if (native_host_channel_) {
+      NativeHostChannel::GatewayCallback gateway;
+      if (native_profile_binding_) {
+        gateway = base::BindRepeating(
+            &BrowserOSServerManager::OnNativeGatewayFrame,
+            weak_factory_.GetWeakPtr(), process_generation_);
+      }
+      native_host_channel_->Start(
+          process_.Duplicate(),
+          base::BindOnce(&BrowserOSServerManager::OnNativeHostReady,
+                         weak_factory_.GetWeakPtr(), process_generation_),
+          base::BindOnce(&BrowserOSServerManager::OnNativeHostExited,
+                         weak_factory_.GetWeakPtr(), process_generation_),
+          std::move(gateway), native_client_connection_enabled_);
+    }
+    if (!started_) {
+      TerminateBrowserOSProcess(
+          base::BindOnce(&BrowserOSServerManager::FinishStop,
+                         process_weak_factory_.GetWeakPtr()));
+    } else if (!native_host_channel_) {
+      LOG(ERROR) << "browseros: Failed to launch Harness Native Host";
+      Stop();
+    }
+    return;
+  }
+#endif
+  if (!started_) {
+    TerminateBrowserOSProcess(
+        base::BindOnce(&BrowserOSServerManager::FinishStop,
+                       process_weak_factory_.GetWeakPtr()));
+    return;
+  }
+
+  if (result.used_fallback && version_store_ && launched_installation_) {
+    if (launched_installation_->downloaded) {
+      version_store_->RejectVersion(launched_installation_->version);
+    }
+    launched_installation_ = version_store_->GetBundled();
+    CompleteUpdate(false);
+  }
+
+  if (!process_.IsValid()) {
+    LOG(ERROR) << "browseros: Failed to launch "
+               << GetManagedServerDescriptor().log_name;
+    InvalidateDownloadedServer();
+    return;
+  }
+
+  is_running_ = true;
+  consecutive_health_failures_ = 0;
+  last_launch_time_ = base::TimeTicks::Now();
+  LOG(INFO) << "browseros: " << GetManagedServerDescriptor().log_name
+            << " started with PID: " << process_.Pid();
+
+  if (server_proxy_) {
+    content::GetIOThreadTaskRunner({})->PostTask(
+        FROM_HERE,
+        base::BindOnce(&BrowserOSServerProxy::SetBackendPort,
+                       base::Unretained(server_proxy_.get()), ports_.server));
+  }
+
+  {
+    base::ScopedAllowBlocking allow_blocking;
+    std::optional<int64_t> creation_time =
+        server_utils::GetProcessCreationTime(process_.Pid());
+    if (creation_time) {
+      server_utils::ServerState state;
+      state.pid = process_.Pid();
+      state.creation_time = *creation_time;
+      if (!state_store_->Write(state)) {
+        LOG(WARNING) << "browseros: Failed to write server state file";
+      }
+    }
+  }
+
+  health_check_timer_.Start(FROM_HERE, kHealthCheckInterval, this,
+                            &BrowserOSServerManager::CheckServerHealth);
+  process_check_timer_.Start(FROM_HERE, kProcessCheckInterval, this,
+                             &BrowserOSServerManager::CheckProcessStatus);
+  // A launched PID is not yet an activated server. Bound startup separately
+  // from normal health monitoring, and only complete an OTA after HTTP health.
+  startup_health_deadline_timer_.Start(
+      FROM_HERE, kStartupGracePeriod,
+      base::BindOnce(&BrowserOSServerManager::OnStartupHealthTimeout,
+                     weak_factory_.GetWeakPtr(), process_generation_));
+  CheckServerHealth();
+}
+
+#if BUILDFLAG(IS_WIN)
+bool BrowserOSServerManager::StartNativeHost(
+    const base::FilePath& executable,
+    std::unique_ptr<NativeProfileBinding> binding,
+    bool enable_client_connection) {
+  if (started_ || stopping_ || is_running_ || launch_in_progress_ ||
+      termination_in_progress_ || !executable.IsAbsolute() || !AcquireLock()) {
+    return false;
+  }
+  native_host_executable_ = executable;
+  native_client_connection_enabled_ = enable_client_connection && binding;
+  native_profile_binding_ = std::move(binding);
+  started_ = true;
+  LaunchBrowserOSProcess();
+  return started_;
+}
+
+bool BrowserOSServerManager::StartNativeHostForProfile(
+    const base::FilePath& executable,
+    Profile& profile,
+    NativeHostPrincipal principal,
+    bool enable_client_connection) {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  auto binding = NativeProfileBinding::Create(
+      profile, std::move(principal),
+      base::BindOnce(&BrowserOSServerManager::OnNativeProfileDestroyed,
+                     weak_factory_.GetWeakPtr()));
+  return binding && StartNativeHost(executable, std::move(binding),
+                                    enable_client_connection);
+}
+
+bool BrowserOSServerManager::RequestNativeClientConnection(
+    content::BrowserContext* profile,
+    const std::string& extension_id,
+    NativeClientConnectionCallback callback) {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  if (!started_ || !is_running_ || !native_profile_binding_ ||
+      !native_profile_binding_->Matches(profile) || !native_host_channel_ ||
+      native_client_host_epoch_.empty() || native_client_callback_) {
+    return false;
+  }
+  const auto id = "browser:client:" + base::Uuid::GenerateRandomV4().AsLowercaseString();
+  if (!native_host_channel_->RequestClientConnection(id, extension_id)) {
+    return false;
+  }
+  // UI 序列持有至多一个请求。关闭、超时和旧代回执共用同一结算点。
+  native_client_request_id_ = id;
+  native_client_callback_ = std::move(callback);
+  native_client_timer_.Start(
+      FROM_HERE, base::Seconds(3),
+      base::BindOnce(&BrowserOSServerManager::FinishNativeClientConnection,
+                     weak_factory_.GetWeakPtr(), std::nullopt));
+  return true;
+}
+
+void BrowserOSServerManager::FinishNativeClientConnection(
+    std::optional<base::DictValue> connection) {
+  native_client_timer_.Stop();
+  native_client_request_id_.clear();
+  if (native_client_callback_) {
+    std::move(native_client_callback_).Run(std::move(connection));
+  }
+}
+
+std::optional<std::string> BrowserOSServerManager::NativeWorkspaceEpoch(
+    content::BrowserContext* profile) const {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  if (!started_ || !is_running_ || !native_profile_binding_ ||
+      !native_profile_binding_->Matches(profile) || !native_host_channel_ ||
+      !native_host_channel_->WorkspaceReady() ||
+      native_workspace_host_epoch_.empty()) {
+    return std::nullopt;
+  }
+  return native_workspace_host_epoch_;
+}
+
+bool BrowserOSServerManager::GrantNativeWorkspace(
+    content::BrowserContext* profile,
+    const std::string& host_epoch,
+    const base::FilePath& root,
+    const std::string& directory_identity,
+    NativeWorkspaceCallback callback) {
+  // 选择器关闭时还要核对打开选择器的 Host 代次。
+  if (NativeWorkspaceEpoch(profile) != host_epoch ||
+      native_workspace_request_ || !root.IsAbsolute() ||
+      native_workspace_revision_ == std::numeric_limits<int>::max()) {
+    return false;
+  }
+  const int revision = ++native_workspace_revision_;
+  return SendNativeWorkspaceRequest(
+      {.revision = revision, .callback = std::move(callback)},
+      base::DictValue()
+          .Set("root", root.AsUTF8Unsafe())
+          .Set("directoryIdentity", directory_identity)
+          .Set("revision", revision));
+}
+
+bool BrowserOSServerManager::RevokeNativeWorkspace(
+    content::BrowserContext* profile,
+    const std::string& workspace_id,
+    NativeWorkspaceCallback callback) {
+  if (!NativeWorkspaceEpoch(profile) || native_workspace_request_ ||
+      !base::Uuid::ParseLowercase(workspace_id).is_valid()) {
+    return false;
+  }
+  return SendNativeWorkspaceRequest(
+      {.workspace_id = workspace_id, .callback = std::move(callback)},
+      base::DictValue().Set("workspaceId", workspace_id));
+}
+
+bool BrowserOSServerManager::SendNativeWorkspaceRequest(
+    NativeWorkspaceRequest request,
+    base::DictValue params) {
+  request.id = "browser:workspace:" + base::Uuid::GenerateRandomV4().AsLowercaseString();
+  const auto& principal = native_profile_binding_->principal();
+  params.Set("hostEpoch", native_workspace_host_epoch_);
+  params.Set("profileBinding", base::DictValue()
+               .Set("profileId", principal.profile_id)
+               .Set("subjectId", principal.subject_id));
+  if (!native_host_channel_->RequestWorkspace(
+          request.id, !request.workspace_id.empty(), std::move(params))) {
+    return false;
+  }
+  native_workspace_request_ = std::move(request);
+  // 回执状态未知时结束原代管道，由原 Host 撤回已安装的授予。
+  native_workspace_timer_.Start(
+      FROM_HERE, base::Seconds(3),
+      base::BindOnce(&BrowserOSServerManager::Stop, weak_factory_.GetWeakPtr()));
+  return true;
+}
+
+void BrowserOSServerManager::OnNativeWorkspaceResponse(
+    const base::DictValue& message) {
+  const auto* id = message.FindString("id");
+  if (!native_workspace_request_ || !id || *id != native_workspace_request_->id) {
+    return;
+  }
+  const auto* error = message.FindDict("error");
+  if (message.size() == 3 && error && error->size() == 2 &&
+      error->FindInt("code") && error->FindString("message")) {
+    FinishNativeWorkspaceRequest(std::nullopt);
+    return;
+  }
+  const auto* result = message.FindDict("result");
+  const auto* epoch = result ? result->FindString("hostEpoch") : nullptr;
+  const auto* workspace = result ? result->FindString("workspaceId") : nullptr;
+  const auto& pending = *native_workspace_request_;
+  if (message.size() != 3 || !result || result->size() != 3 || !epoch ||
+      *epoch != native_workspace_host_epoch_ || !workspace ||
+      !base::Uuid::ParseLowercase(*workspace).is_valid()) {
+    Stop();
+    return;
+  }
+  base::DictValue receipt;
+  if (pending.workspace_id.empty()) {
+    if (result->FindInt("revision") != pending.revision) {
+      Stop();
+      return;
+    }
+    receipt.Set("workspaceId", *workspace);
+  } else {
+    auto revoked = result->FindBool("revoked");
+    if (*workspace != pending.workspace_id || !revoked.has_value()) {
+      Stop();
+      return;
+    }
+    receipt.Set("revoked", *revoked);
+  }
+  FinishNativeWorkspaceRequest(std::move(receipt));
+}
+
+void BrowserOSServerManager::FinishNativeWorkspaceRequest(
+    std::optional<base::DictValue> result) {
+  native_workspace_timer_.Stop();
+  if (native_workspace_request_) {
+    auto callback = std::move(native_workspace_request_->callback);
+    native_workspace_request_.reset();
+    std::move(callback).Run(std::move(result));
+  }
+}
+
+void BrowserOSServerManager::StartNativeSnapshotProbe(
+    const base::FilePath& executable,
+    base::TimeTicks deadline) {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  if (started_ || stopping_ || launch_in_progress_) {
+    return;
+  }
+  const auto action = base::CommandLine::ForCurrentProcess()->GetSwitchValueASCII(
+      kSnapshotProbeAction);
+  if (action == "profile-close") {
+    base::FilePath root;
+    auto* profiles = g_browser_process->profile_manager();
+    if (profiles && base::PathService::Get(chrome::DIR_USER_DATA, &root)) {
+      // 单独的普通验收 Profile 走真实卸载路径，主窗口仍可关闭浏览器。
+      profiles->CreateProfileAsync(
+          root.Append(FILE_PATH_LITERAL("Harness Profile Probe")),
+          base::BindOnce(&BrowserOSServerManager::OnNativeProbeProfileCreated,
+                         weak_factory_.GetWeakPtr(), executable));
+      return;
+    }
+  } else if (auto* tab = FindSnapshotProbeTab(SnapshotProbeUrl())) {
+    OnNativeProbeProfileCreated(
+        executable, Profile::FromBrowserContext(tab->GetBrowserContext()));
+    return;
+  }
+  if (base::TimeTicks::Now() < deadline) {
+    native_probe_timer_.Start(
+        FROM_HERE, base::Milliseconds(50),
+        base::BindOnce(&BrowserOSServerManager::StartNativeSnapshotProbe,
+                       weak_factory_.GetWeakPtr(), executable, deadline));
+  }
+}
+
+void BrowserOSServerManager::OnNativeProbeProfileCreated(
+    const base::FilePath& executable,
+    Profile* profile) {
+  if (profile) {
+    StartNativeHostForProfile(
+        executable, *profile, SnapshotProbePrincipal(),
+        base::CommandLine::ForCurrentProcess()->HasSwitch(kNativeClientConnectionProbe));
+  }
+}
+
+void BrowserOSServerManager::OnNativeProfileDestroyed() {
+  LOG(INFO) << "browseros: Harness Native Profile destroyed; generation="
+            << process_generation_;
+  RevokeNativeSnapshot();
+  Stop();
+}
+
+bool BrowserOSServerManager::GrantNativeSnapshot(
+    content::BrowserContext* profile,
+    content::WebContents* tab,
+    base::TimeDelta ttl) {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  return started_ && native_profile_binding_ && native_browser_gateway_ &&
+         native_profile_binding_->Matches(profile) && tab &&
+         tab->GetBrowserContext() == profile &&
+         native_browser_gateway_->Grant(*tab, ttl);
+}
+
+bool BrowserOSServerManager::RequestNativeSnapshotGrant(
+    content::BrowserContext* profile,
+    content::WebContents* tab,
+    content::RenderFrameHost* requester,
+    NativeBrowserGrantCallback callback) {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  if (!started_ || !native_profile_binding_ || !native_browser_gateway_ ||
+      !native_profile_binding_->Matches(profile) || !tab ||
+      tab->GetBrowserContext() != profile || !requester ||
+      requester->GetBrowserContext() != profile || !callback) {
+    return false;
+  }
+  // 扩展只提交 tabId，当前文档和授予期限由 Chromium 决定。
+  auto* frame = tab->GetPrimaryMainFrame();
+  return frame && frame->GetLastCommittedURL().SchemeIsHTTPOrHTTPS() &&
+         native_browser_gateway_->Grant(*tab, base::Seconds(30), requester,
+                                        std::move(callback));
+}
+
+void BrowserOSServerManager::RevokeNativeSnapshot() {
+  DCHECK_CURRENTLY_ON(content::BrowserThread::UI);
+  if (native_browser_gateway_) {
+    native_browser_gateway_->Revoke();
+  }
+}
+
+void BrowserOSServerManager::OnNativeGatewayFrame(
+    uint64_t generation,
+    base::DictValue message,
+    base::ScopedClosureRunner /*slot*/) {
+  if (!started_ || generation != process_generation_) {
+    return;
+  }
+  if (!message.contains("method")) {
+    const std::string* id = message.FindString("id");
+    if (id && id->starts_with("browser:grant:")) {
+      if (native_browser_gateway_) {
+        native_browser_gateway_->ReceiveGrantReceipt(message);
+      }
+      return;
+    }
+    if (id && id->starts_with("browser:workspace:")) {
+      OnNativeWorkspaceResponse(message);
+      return;
+    }
+    if (!native_client_callback_ || !id || *id != native_client_request_id_) {
+      return;
+    }
+    auto* result = message.FindDict("result");
+    const auto port = result ? result->FindInt("port") : std::nullopt;
+    const auto expires_at = result ? result->FindDouble("expiresAt") : std::nullopt;
+    const auto* epoch = result ? result->FindString("hostEpoch") : nullptr;
+    const auto* ticket = result ? result->FindString("ticket") : nullptr;
+    if (message.size() != 3 || !result || result->size() != 4 || !port ||
+        *port < 1 || *port > 65535 || !expires_at || *expires_at <= 0 ||
+        !epoch || *epoch != native_client_host_epoch_ || !ticket ||
+        ticket->size() != 43 ||
+        !base::ContainsOnlyChars(*ticket,
+            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")) {
+      FinishNativeClientConnection(std::nullopt);
+      return;
+    }
+    FinishNativeClientConnection(std::move(*result));
+    return;
+  }
+  if (!native_browser_gateway_) {
+    return;
+  }
+  if (!native_browser_gateway_->Receive(message)) {
+    return;
+  }
+  // 仅显式实进程探针在同步进入后制造撤权、断线竞态。
+  const auto* command = base::CommandLine::ForCurrentProcess();
+  if (!command->HasSwitch(kSnapshotProbeUrl)) {
+    return;
+  }
+  LOG(INFO) << "browseros: Harness Native AX entered invocation="
+            << *message.FindDict("params")->FindString("invocationId");
+  const auto action = command->GetSwitchValueASCII(kSnapshotProbeAction);
+  if (action == "revoke") {
+    RevokeNativeSnapshot();
+  } else if (action == "disconnect") {
+    native_host_channel_->CloseInput();
+  }
+}
+
+void BrowserOSServerManager::SelectNativeSnapshotProbe(
+    uint64_t generation,
+    base::TimeTicks deadline) {
+  if (!started_ || generation != process_generation_ ||
+      !native_browser_gateway_) {
+    return;
+  }
+  const auto* command = base::CommandLine::ForCurrentProcess();
+  auto* selected = FindSnapshotProbeTab(SnapshotProbeUrl());
+  const bool foreign =
+      command->GetSwitchValueASCII(kSnapshotProbeAction) == "foreign";
+  if (selected && foreign) {
+    // 真的第二个 BrowserContext 存在时，错误 Profile 不能给所选 Tab 签发。
+    auto* profile = Profile::FromBrowserContext(selected->GetBrowserContext());
+    auto* other = profile->GetPrimaryOTRProfile(/*create_if_needed=*/true);
+    CHECK(other && other != profile);
+    CHECK(!GrantNativeSnapshot(other, selected, base::Seconds(25)));
+    LOG(INFO) << "browseros: Harness Native AX wrong Profile refused";
+    return;
+  }
+  if (selected &&
+      GrantNativeSnapshot(selected->GetBrowserContext(), selected,
+                          base::Seconds(25))) {
+    LOG(INFO) << "browseros: Harness Native AX grant selected";
+    return;
+  }
+  if (base::TimeTicks::Now() < deadline) {
+    base::SingleThreadTaskRunner::GetCurrentDefault()->PostDelayedTask(
+        FROM_HERE,
+        base::BindOnce(&BrowserOSServerManager::SelectNativeSnapshotProbe,
+                       weak_factory_.GetWeakPtr(), generation, deadline),
+        base::Milliseconds(50));
+  }
+}
+
+void BrowserOSServerManager::OnNativeHostReady(uint64_t generation,
+                                               std::string host_epoch) {
+  if (!started_ || generation != process_generation_) {
+    return;
+  }
+  if (host_epoch.empty() ||
+      (native_profile_binding_ && !native_host_channel_->GatewayReady() &&
+       !native_host_channel_->ClientConnectionReady() &&
+       !native_host_channel_->WorkspaceReady())) {
+    LOG(ERROR) << "browseros: Harness Native Host failed private health probe";
+    Stop();
+    return;
+  }
+  is_running_ = true;
+  if (native_host_channel_->ClientConnectionReady()) {
+    native_client_host_epoch_ = host_epoch;
+  }
+  if (native_host_channel_->WorkspaceReady()) {
+    native_workspace_host_epoch_ = host_epoch;
+  }
+  LOG(INFO) << "browseros: Harness Native Host ready; generation=" << generation
+            << " pid=" << process_.Pid() << " hostEpoch=" << host_epoch;
+  if (native_profile_binding_ && native_host_channel_->GatewayReady()) {
+    native_browser_gateway_ = std::make_unique<NativeBrowserGateway>(
+        native_host_channel_, *native_profile_binding_, host_epoch);
+    const auto* command = base::CommandLine::ForCurrentProcess();
+    if (command->GetSwitchValueASCII(kSnapshotProbeAction) == "profile-close" &&
+        SnapshotProbeUrl().is_valid()) {
+      g_browser_process->profile_manager()->ClearFirstBrowserWindowKeepAlive(
+          native_profile_binding_->profile());
+    } else if (command->HasSwitch(kSnapshotProbeUrl) &&
+               command->GetSwitchValueASCII(kSnapshotProbeAction) !=
+                   "extension-grant") {
+      SelectNativeSnapshotProbe(generation,
+                                base::TimeTicks::Now() + base::Seconds(10));
+    }
+  }
+}
+
+void BrowserOSServerManager::OnNativeHostExited(uint64_t generation) {
+  if (started_ && generation == process_generation_) {
+    Stop();
+  }
+}
+#endif
+
+void BrowserOSServerManager::StartUpdater() {
+  if (updater_started_ || !started_) {
+    return;
+  }
+  const ManagedServerDescriptor& descriptor = GetManagedServerDescriptor();
+  if (!updater_) {
+    if (base::CommandLine::ForCurrentProcess()->HasSwitch(
+            browseros::kDisableServerUpdater) ||
+        !descriptor.enable_updater) {
+      return;
+    }
+    updater_ = std::make_unique<browseros_server::BrowserOSServerUpdater>(this);
+  }
+  updater_started_ = true;
+  updater_->Start();
+}
+
+void BrowserOSServerManager::CompleteUpdate(bool success) {
+  is_updating_ = false;
+  if (update_complete_callback_) {
+    std::move(update_complete_callback_).Run(success);
+  }
+}
+
+void BrowserOSServerManager::TerminateBrowserOSProcess(
+    base::OnceCallback<void()> callback) {
+  // Stop supersedes a queued restart but shares the same termination. Never
+  // launch a replacement or release the profile lock while that kill is
+  // pending.
+  termination_callback_ = std::move(callback);
+  if (termination_in_progress_) {
+    return;
+  }
+  readiness_loader_.reset();
+  health_check_timer_.Stop();
+  process_check_timer_.Stop();
+  startup_health_retry_timer_.Stop();
+  startup_health_deadline_timer_.Stop();
+  health_check_in_progress_ = false;
+  ++process_generation_;
+  ClearRunningInstallation();
+  if (!process_.IsValid()) {
+    std::move(termination_callback_).Run();
+    return;
+  }
+
+  termination_in_progress_ = true;
+#if BUILDFLAG(IS_WIN)
+  if (native_host_channel_) {
+    // 保留原进程句柄，先发送 EOF，再收集退出码与父端管道。
+    native_host_channel_->CloseInput();
+    base::ThreadPool::PostTaskAndReplyWithResult(
+        FROM_HERE,
+        {base::MayBlock(), base::WithBaseSyncPrimitives(),
+         base::TaskPriority::USER_BLOCKING,
+         base::TaskShutdownBehavior::BLOCK_SHUTDOWN},
+        base::BindOnce(
+            [](scoped_refptr<NativeHostChannel> channel,
+               base::Process process) {
+              int exit_code = -1;
+              const bool orderly =
+                  process.WaitForExitWithTimeout(base::Seconds(8), &exit_code);
+              if (!orderly) {
+                process.Terminate(1, false);
+                if (!process.WaitForExitWithTimeout(base::Seconds(5),
+                                                    &exit_code)) {
+                  return false;
+                }
+              }
+              LOG(INFO) << "browseros: Harness Native Host exit code="
+                        << exit_code << " eof=" << orderly;
+              return channel->WaitForDrain();
+            },
+            native_host_channel_, process_.Duplicate()),
+        base::BindOnce(&BrowserOSServerManager::OnTerminateProcessComplete,
+                       process_weak_factory_.GetWeakPtr()));
+    return;
+  }
+#endif
+  base::ThreadPool::PostTaskAndReplyWithResult(
+      FROM_HERE,
+      {base::MayBlock(), base::WithBaseSyncPrimitives(),
+       base::TaskPriority::USER_BLOCKING,
+       base::TaskShutdownBehavior::BLOCK_SHUTDOWN},
+      base::BindOnce(
+          [](std::shared_ptr<ProcessController> controller,
+             base::Process process) {
+            int exit_code = 0;
+#if BUILDFLAG(IS_POSIX)
+            if (kill(process.Pid(), SIGTERM) != 0) {
+              return errno == ESRCH;
+            }
+            // Unlike orphan recovery, this is our child. waitpid must reap it:
+            // kill(pid, 0) alone treats an exited zombie as a live server.
+            if (controller->WaitForExitWithTimeout(&process, base::Seconds(5),
+                                                   &exit_code)) {
+              return true;
+            }
+#endif
+            controller->Terminate(&process, false);
+            return controller->WaitForExitWithTimeout(
+                &process, base::Seconds(5), &exit_code);
+          },
+          process_controller_, process_.Duplicate()),
+      base::BindOnce(&BrowserOSServerManager::OnTerminateProcessComplete,
+                     process_weak_factory_.GetWeakPtr()));
+}
+
+void BrowserOSServerManager::OnTerminateProcessComplete(bool killed) {
+  termination_in_progress_ = false;
+  if (!killed) {
+    LOG(ERROR) << "browseros: Managed server termination failed; "
+                  "refusing to launch a second server";
+    termination_callback_.Reset();
+    is_restarting_ = false;
+    CompleteUpdate(false);
+    return;
+  }
+  process_.Close();
+#if BUILDFLAG(IS_WIN)
+  native_browser_gateway_.reset();
+  native_host_channel_.reset();
+#endif
+  if (termination_callback_) {
+    std::move(termination_callback_).Run();
+  }
+}
+
+void BrowserOSServerManager::OnProcessExited(int exit_code) {
+  if (!started_ || termination_in_progress_) {
+    return;
+  }
+  LOG(INFO) << "browseros: Managed server exited with code " << exit_code;
+  const bool was_starting = !running_installation_.has_value();
+  const base::TimeDelta uptime = base::TimeTicks::Now() - last_launch_time_;
+  health_check_timer_.Stop();
+  process_check_timer_.Stop();
+  startup_health_retry_timer_.Stop();
+  startup_health_deadline_timer_.Stop();
+  readiness_loader_.reset();
+  health_check_in_progress_ = false;
+  ++process_generation_;
+  process_.Close();
+  ClearRunningInstallation();
+
+  if (exit_code == kExitCodeSuccess && !was_starting) {
+    is_restarting_ = false;
+    return;
+  }
+  if (exit_code == kExitCodePortConflict) {
+    advance_port_on_restart_ = true;
+  }
+  if (uptime < kStartupGracePeriod) {
+    ++consecutive_startup_failures_;
+  } else {
+    consecutive_startup_failures_ = 0;
+  }
+
+  // A binary can pass --version yet fail during real initialization. Reject a
+  // failed first launch immediately, but retry port conflicts on another port.
+  if ((was_starting && exit_code != kExitCodePortConflict) ||
+      consecutive_startup_failures_ >= kMaxStartupFailures) {
+    InvalidateDownloadedServer();
+    return;
+  }
+
+  is_restarting_ = false;
+  RestartBrowserOSProcess();
+}
+
+void BrowserOSServerManager::CheckServerHealth() {
+  if (!is_running_ || health_check_in_progress_ || termination_in_progress_) {
+    return;
+  }
+  health_check_in_progress_ = true;
+  const uint64_t generation = process_generation_;
+  health_checker_->CheckHealth(
+      ports_.server, std::string(GetManagedServerDescriptor().health_path),
+      base::BindOnce(
+          [](base::WeakPtr<BrowserOSServerManager> manager, uint64_t generation,
+             bool success) {
+            // A late response from the old port/process must not mark its
+            // replacement healthy or complete the replacement's activation.
+            if (manager && generation == manager->process_generation_) {
+              manager->health_check_in_progress_ = false;
+              manager->OnHealthCheckComplete(success);
+            }
+          },
+          weak_factory_.GetWeakPtr(), generation));
+}
+
+void BrowserOSServerManager::CheckProcessStatus() {
+  if (!is_running_ || !process_.IsValid() || termination_in_progress_) {
+    return;
+  }
+
+  int exit_code = 0;
+  bool exited = process_.WaitForExitWithTimeout(base::TimeDelta(), &exit_code);
+  VLOG(1) << "browseros: CheckProcessStatus PID: " << process_.Pid()
+          << ", WaitForExitWithTimeout returned: " << exited
+          << ", exit_code: " << exit_code;
+
+  if (exited) {
+    OnProcessExited(exit_code);
+  }
+}
+
+void BrowserOSServerManager::OnHealthCheckComplete(bool success) {
+  if (!is_running_ || termination_in_progress_) {
+    return;
+  }
+  if (success) {
+    consecutive_health_failures_ = 0;
+    if (!running_installation_ && launched_installation_) {
+      running_installation_ = launched_installation_;
+      startup_health_retry_timer_.Stop();
+      startup_health_deadline_timer_.Stop();
+      is_restarting_ = false;
+      if (local_state_) {
+        const base::Version version = GetRunningVersion();
+        local_state_->SetString(browseros_server::kServerVersion,
+                                version.IsValid() ? version.GetString() : "");
+        local_state_->SetBoolean(browseros_server::kRestartServerRequested,
+                                 false);
+      }
+      LOG(INFO) << "browseros: Confirmed healthy server "
+                << (GetRunningVersion().IsValid()
+                        ? GetRunningVersion().GetString()
+                        : "(unknown version)");
+      CompleteUpdate(true);
+      StartUpdater();
+      if (updater_) {
+        updater_->OnServerActivated();
+      }
+      MaybeActivateReadyVersion();
+    }
+    return;
+  }
+
+  if (!running_installation_ && launched_installation_) {
+    // An independent deadline also covers hung HTTP requests; this short retry
+    // allows normal server startup latency without publishing an active
+    // version.
+    startup_health_retry_timer_.Start(
+        FROM_HERE, kStartupHealthRetryInterval, this,
+        &BrowserOSServerManager::CheckServerHealth);
+    return;
+  }
+
+  if (++consecutive_health_failures_ >= kMaxConsecutiveHealthCheckFailures) {
+    consecutive_health_failures_ = 0;
+    if (launched_installation_ && launched_installation_->downloaded) {
+      InvalidateDownloadedServer();
+    } else {
+      RestartBrowserOSProcess();
+    }
+  }
+}
+
+void BrowserOSServerManager::OnStartupHealthTimeout(uint64_t generation) {
+  if (!started_ || generation != process_generation_ || running_installation_) {
+    return;
+  }
+  LOG(ERROR)
+      << "browseros: Server did not become healthy before startup deadline";
+  InvalidateDownloadedServer();
+}
+
+void BrowserOSServerManager::InvalidateDownloadedServer() {
+  if (!started_) {
+    return;
+  }
+  if (!launched_installation_ || !launched_installation_->downloaded ||
+      !version_store_) {
+    LOG(ERROR) << "browseros: Bundled server unavailable; stopping sidecar";
+    CompleteUpdate(false);
+    Stop();
+    return;
+  }
+
+  const base::Version rejected = launched_installation_->version;
+  LOG(WARNING) << "browseros: Rejecting failed server " << rejected.GetString();
+  is_restarting_ = true;
+  TerminateBrowserOSProcess(
+      base::BindOnce(&BrowserOSServerManager::OnRejectedProcessStopped,
+                     weak_factory_.GetWeakPtr(), rejected));
+}
+
+void BrowserOSServerManager::OnRejectedProcessStopped(
+    const base::Version& version) {
+  if (!started_ || !version_store_) {
+    return;
+  }
+  version_store_->RejectVersion(version);
+  next_installation_.reset();
+  CompleteUpdate(false);
+  consecutive_startup_failures_ = 0;
+  // Usually this selects the bundle; a newer ready download that arrived while
+  // the old process failed is preserved and remains eligible for this launch.
+  ContinueRestartAfterTerminate();
+}
+
+void BrowserOSServerManager::RestartBrowserOSProcess() {
+  LOG(INFO) << "browseros: Restarting "
+            << GetManagedServerDescriptor().log_name;
+
+  if (!started_ || !version_store_ || !version_store_->initialized() ||
+      launch_in_progress_ || is_restarting_ || is_updating_) {
+    LOG(INFO) << "browseros: Restart already in progress or not initialized";
+    return;
+  }
+  is_restarting_ = true;
+
+  health_check_timer_.Stop();
+  process_check_timer_.Stop();
+
+  TerminateBrowserOSProcess(
+      base::BindOnce(&BrowserOSServerManager::ContinueRestartAfterTerminate,
+                     weak_factory_.GetWeakPtr()));
+}
+
+void BrowserOSServerManager::ContinueRestartAfterTerminate() {
+  base::CommandLine* cl = base::CommandLine::ForCurrentProcess();
+  std::set<int> assigned;
+  assigned.insert(ports_.cdp);
+  assigned.insert(ports_.proxy);
+  assigned.insert(proxy_https_port_);
+
+  const int previous_server_port = ports_.server;
+  if (!cl->HasSwitch(browseros::kServerPort)) {
+    const bool advance_port = advance_port_on_restart_;
+    const int starting_port =
+        advance_port ? previous_server_port + 1 : previous_server_port;
+    ports_.server = FindAvailableServerPort(starting_port, assigned,
+                                            /*allow_reuse=*/!advance_port);
+  }
+  advance_port_on_restart_ = false;
+  assigned.insert(ports_.server);
+
+  if (ports_.server == previous_server_port) {
+    LOG(INFO) << "browseros: Restart keeping server port - "
+              << ports_.DebugString();
+  } else {
+    LOG(INFO) << "browseros: Restart moved server port from "
+              << previous_server_port << " to " << ports_.server << " - "
+              << ports_.DebugString();
+  }
+
+  SavePortsToPrefs();
+  LaunchBrowserOSProcess();
+}
+
+void BrowserOSServerManager::RestartServerForUpdate(
+    UpdateCompleteCallback callback) {
+  LOG(INFO) << "browseros: Restarting server for OTA update";
+
+  if (!started_ || launch_in_progress_ || termination_in_progress_ ||
+      is_restarting_ || is_updating_) {
+    LOG(WARNING) << "browseros: Restart already in progress, deferring update";
+    std::move(callback).Run(false);
+    return;
+  }
+
+  is_updating_ = true;
+  update_complete_callback_ = std::move(callback);
+
+  is_restarting_ = true;
+  health_check_timer_.Stop();
+  process_check_timer_.Stop();
+
+  TerminateBrowserOSProcess(
+      base::BindOnce(&BrowserOSServerManager::ContinueUpdateAfterTerminate,
+                     weak_factory_.GetWeakPtr()));
+}
+
+void BrowserOSServerManager::ContinueUpdateAfterTerminate() {
+  ContinueRestartAfterTerminate();
+}
+
+ServerVersionStore& BrowserOSServerManager::GetVersionStore() {
+  CHECK(version_store_);
+  return *version_store_;
+}
+
+base::Version BrowserOSServerManager::GetRunningVersion() const {
+  return running_installation_ ? running_installation_->version
+                               : base::Version();
+}
+
+void BrowserOSServerManager::MaybeActivateReadyVersion() {
+  if (!started_ || !running_installation_ || !is_running_ || is_restarting_ ||
+      is_updating_ || launch_in_progress_ || termination_in_progress_ ||
+      readiness_loader_ || !version_store_ || !version_store_->initialized()) {
+    return;
+  }
+  const ServerInstallation target = version_store_->GetBestAvailable();
+  const base::Version running = GetRunningVersion();
+  if (!target.downloaded || (running.IsValid() && target.version <= running)) {
+    return;
+  }
+
+  const std::string readiness_path(
+      GetManagedServerDescriptor().updater.readiness_path);
+  if (readiness_path.empty()) {
+    ActivateInstallation(target);
+    return;
+  }
+
+  auto request = std::make_unique<network::ResourceRequest>();
+  request->url =
+      GURL("http://127.0.0.1:" + base::NumberToString(ports_.server) +
+           readiness_path);
+  request->credentials_mode = network::mojom::CredentialsMode::kOmit;
+  readiness_loader_ = network::SimpleURLLoader::Create(
+      std::move(request), GetStatusTrafficAnnotation());
+  readiness_loader_->SetTimeoutDuration(browseros_server::kStatusCheckTimeout);
+  readiness_loader_->DownloadToString(
+      g_browser_process->system_network_context_manager()
+          ->GetURLLoaderFactory(),
+      base::BindOnce(&BrowserOSServerManager::OnReadinessChecked,
+                     weak_factory_.GetWeakPtr(), target, process_generation_),
+      4096);
+}
+
+void BrowserOSServerManager::OnReadinessChecked(
+    ServerInstallation installation,
+    uint64_t generation,
+    std::optional<std::string> response) {
+  readiness_loader_.reset();
+  if (!started_ || generation != process_generation_ || !version_store_ ||
+      !running_installation_) {
+    return;
+  }
+  // Unavailable/malformed readiness is not consent to interrupt work. Keep the
+  // ready installation and let the independent activation timer try again.
+  const std::optional<base::Value> status =
+      response ? base::JSONReader::Read(*response, base::JSON_PARSE_RFC)
+               : std::nullopt;
+  if (!status || !status->is_dict() ||
+      !status->GetDict().FindBool("can_update").value_or(false)) {
+    LOG(INFO) << "browseros: Server busy or readiness unknown; keeping version "
+              << installation.version.GetString() << " ready for retry";
+    return;
+  }
+  const base::Version best = version_store_->GetBestAvailable().version;
+  if (!best.IsValid() || best != installation.version) {
+    MaybeActivateReadyVersion();
+    return;
+  }
+  ActivateInstallation(installation);
+}
+
+void BrowserOSServerManager::ActivateInstallation(
+    const ServerInstallation& installation) {
+  if (!started_ || is_restarting_ || is_updating_ || launch_in_progress_ ||
+      termination_in_progress_) {
+    return;
+  }
+  next_installation_ = installation;
+  const base::Version old_version = GetRunningVersion();
+  RestartServerForUpdate(base::BindOnce(
+      &BrowserOSServerManager::OnReadyVersionActivated,
+      weak_factory_.GetWeakPtr(), old_version, installation.version));
+}
+
+void BrowserOSServerManager::OnReadyVersionActivated(
+    const base::Version& old_version,
+    const base::Version& new_version,
+    bool success) {
+  base::DictValue properties;
+  properties.Set("old_version",
+                 old_version.IsValid() ? old_version.GetString() : "unknown");
+  properties.Set("new_version", new_version.GetString());
+  if (!success) {
+    properties.Set("stage", "activation");
+    properties.Set("error", "Prepared server failed to become healthy");
+  }
+  browseros_metrics::BrowserOSMetrics::Log(
+      success ? "server.ota.success" : "server.ota.error",
+      std::move(properties));
+}
+
+void BrowserOSServerManager::OnAllowRemoteInMCPChanged() {
+  if (!is_running_ || !local_state_) {
+    return;
+  }
+
+  bool new_value =
+      local_state_->GetBoolean(browseros_server::kAllowRemoteInMCP);
+
+  if (new_value != allow_remote_in_mcp_) {
+    LOG(INFO) << "browseros: allow_remote_in_mcp preference changed from "
+              << (allow_remote_in_mcp_ ? "true" : "false") << " to "
+              << (new_value ? "true" : "false") << ", restarting server...";
+
+    allow_remote_in_mcp_ = new_value;
+
+    if (server_proxy_) {
+      content::GetIOThreadTaskRunner({})->PostTask(
+          FROM_HERE,
+          base::BindOnce(&BrowserOSServerProxy::SetAllowRemote,
+                         base::Unretained(server_proxy_.get()), new_value));
+    }
+
+    RestartBrowserOSProcess();
+  }
+}
+
+void BrowserOSServerManager::OnProxyPortChanged() {
+  if (!is_running_ || !local_state_) {
+    return;
+  }
+  if (base::CommandLine::ForCurrentProcess()->HasSwitch(
+          browseros::kProxyPort)) {
+    LOG(INFO) << "browseros: Ignoring proxy_port pref change "
+              << "(CLI --browseros-proxy-port overrides)";
+    return;
+  }
+
+  int new_port = local_state_->GetInteger(browseros_server::kProxyPort);
+  if (new_port <= 0) {
+    new_port = browseros_server::kDefaultProxyPort;
+  }
+  if (new_port == ports_.proxy) {
+    return;
+  }
+  if (!net::IsPortValid(new_port)) {
+    LOG(WARNING) << "browseros: Invalid proxy port " << new_port
+                 << " (must be 1-65535), ignoring pref change";
+    return;
+  }
+  if (new_port == ports_.cdp || new_port == ports_.server) {
+    LOG(WARNING) << "browseros: Proxy port " << new_port
+                 << " collides with another bound port, ignoring pref change";
+    return;
+  }
+
+  LOG(INFO) << "browseros: proxy_port preference changed from " << ports_.proxy
+            << " to " << new_port << ", rebinding proxy and restarting server";
+  ports_.proxy = new_port;
+  SavePortsToPrefs();
+  StopProxy();
+  StartProxy();
+  RestartBrowserOSProcess();
+}
+
+void BrowserOSServerManager::OnRestartServerRequestedChanged() {
+  if (!local_state_) {
+    return;
+  }
+
+  bool restart_requested =
+      local_state_->GetBoolean(browseros_server::kRestartServerRequested);
+
+  if (!restart_requested) {
+    return;
+  }
+
+  LOG(INFO) << "browseros: Server restart requested via preference";
+  RestartBrowserOSProcess();
+}
+
+base::FilePath BrowserOSServerManager::GetBrowserOSServerResourcesPath() const {
+  base::CommandLine* command_line = base::CommandLine::ForCurrentProcess();
+  if (command_line->HasSwitch(browseros::kServerResourcesDir)) {
+    base::FilePath custom_path =
+        command_line->GetSwitchValuePath(browseros::kServerResourcesDir);
+    LOG(INFO) << "browseros: Using custom resources dir from command line: "
+              << custom_path;
+    return custom_path;
+  }
+
+  base::FilePath exe_dir;
+
+#if BUILDFLAG(IS_MAC)
+  if (!base::PathService::Get(base::DIR_EXE, &exe_dir)) {
+    LOG(ERROR) << "browseros: Failed to get executable directory";
+    return base::FilePath();
+  }
+  exe_dir = exe_dir.DirName().Append("Resources");
+
+#elif BUILDFLAG(IS_WIN)
+  if (!base::PathService::Get(base::DIR_EXE, &exe_dir)) {
+    LOG(ERROR) << "browseros: Failed to get executable directory";
+    return base::FilePath();
+  }
+  exe_dir = exe_dir.AppendASCII(version_info::GetVersionNumber());
+
+#elif BUILDFLAG(IS_LINUX)
+  if (!base::PathService::Get(base::DIR_EXE, &exe_dir)) {
+    LOG(ERROR) << "browseros: Failed to get executable directory";
+    return base::FilePath();
+  }
+#endif
+
+  return exe_dir.Append(GetManagedServerDescriptor().bundle_dir)
+      .Append(FILE_PATH_LITERAL("default"))
+      .Append(FILE_PATH_LITERAL("resources"));
+}
+
+base::FilePath BrowserOSServerManager::GetBrowserOSExecutionDir() const {
+  base::FilePath user_data_dir;
+  if (!base::PathService::Get(chrome::DIR_USER_DATA, &user_data_dir)) {
+    LOG(ERROR) << "browseros: Failed to resolve DIR_USER_DATA path";
+    return base::FilePath();
+  }
+
+  base::FilePath exec_dir =
+      user_data_dir.Append(FILE_PATH_LITERAL(".browseros"));
+
+  base::ScopedAllowBlocking allow_blocking;
+  if (!base::PathExists(exec_dir)) {
+    if (!base::CreateDirectory(exec_dir)) {
+      LOG(ERROR) << "browseros: Failed to create execution directory: "
+                 << exec_dir;
+      return base::FilePath();
+    }
+  }
+
+  LOG(INFO) << "browseros: Using execution directory: " << exec_dir;
+  return exec_dir;
+}
+
+base::FilePath BrowserOSServerManager::GetBrowserOSServerExecutablePath()
+    const {
+  base::FilePath browseros_exe =
+      GetBrowserOSServerResourcesPath()
+          .Append(FILE_PATH_LITERAL("bin"))
+          .Append(GetManagedServerDescriptor().binary_name);
+
+#if BUILDFLAG(IS_WIN)
+  browseros_exe = browseros_exe.AddExtension(FILE_PATH_LITERAL(".exe"));
+#endif
+
+  return browseros_exe;
+}
+
+}  // namespace browseros
