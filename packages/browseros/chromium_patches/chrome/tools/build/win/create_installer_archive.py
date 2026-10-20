diff --git a/chrome/tools/build/win/create_installer_archive.py b/chrome/tools/build/win/create_installer_archive.py
--- a/chrome/tools/build/win/create_installer_archive.py
+++ b/chrome/tools/build/win/create_installer_archive.py
@@ -211,8 +211,18 @@
         for src_path in src_paths:
             dst_path = os.path.join(dst_dir, os.path.basename(src_path))
             if not os.path.exists(dst_path):
-                g_archive_inputs.append(os.path.relpath(src_path, src_dir))
-                shutil.copy(src_path, dst_dir)
+                if os.path.isdir(src_path):
+                    # Directory entries preserve complete bundled runtimes,
+                    # including nested packages, native libraries and data.
+                    shutil.copytree(src_path, dst_path)
+                    for root, dirs, files in os.walk(src_path):
+                        g_archive_inputs.append(os.path.relpath(root, src_dir))
+                        g_archive_inputs.extend(
+                            os.path.relpath(os.path.join(root, name), src_dir)
+                            for name in files)
+                else:
+                    g_archive_inputs.append(os.path.relpath(src_path, src_dir))
+                    shutil.copy(src_path, dst_dir)


 def GenerateDiffPatch(options, orig_file, new_file, patch_file):
