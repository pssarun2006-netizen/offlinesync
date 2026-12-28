cmake_minimum_required(VERSION 3.24)
get_filename_component(project "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)
get_filename_component(parent "${project}" DIRECTORY)
get_filename_component(folder "${project}" NAME)

# The portable runtime can be supplied at packaging time or already bundled.
if(DEFINED NODE_HOME)
  file(MAKE_DIRECTORY "${project}/build-wasi/runtime")
  foreach(name IN ITEMS node.exe LICENSE)
    file(COPY_FILE "${NODE_HOME}/${name}" "${project}/build-wasi/runtime/${name}" ONLY_IF_DIFFERENT)
  endforeach()
endif()

set(entries .gitignore .github CMakeLists.txt README.md LICENSE "Start Lab.cmd" "Start Admissions.cmd" live
  include scenarios sql src tests third-party tools
  web/src web/dist web/build.mjs web/index.html web/style.css web/package.json
  web/package-lock.json web/api.test.mjs web/browser.test.mjs web/live.test.mjs web/live-store.test.mjs
  web/live-http.test.mjs web/admissions.html web/admissions.css web/gate-worker.js
  build-wasi/offline-sync.wasm build-wasi/lab-tests.wasm build-wasi/retry-regression.wasm
  build-wasi/runtime/node.exe build-wasi/runtime/LICENSE)
list(TRANSFORM entries PREPEND "${folder}/")
set(release_dir "${project}/build-release")
file(MAKE_DIRECTORY "${release_dir}")
file(READ "${project}/web/package.json" package)
string(JSON version GET "${package}" version)
set(archive "${release_dir}/OfflineSync-Admissions-and-Lab-${version}-windows-x64.zip")
string(RANDOM LENGTH 12 suffix)
set(staging "${archive}.${suffix}.tmp")
execute_process(COMMAND "${CMAKE_COMMAND}" -E tar cf "${staging}" --format=zip -- ${entries}
  WORKING_DIRECTORY "${parent}" COMMAND_ERROR_IS_FATAL ANY)
file(RENAME "${staging}" "${archive}")
message(STATUS "Created ${archive}")
