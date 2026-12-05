把 wb2api.exe 放在这个目录。

来源：https://github.com/linguo2625469/workbuddy2api-panel/releases
选最新的 wb2api-panel-vX.Y.Z-windows-amd64.zip，解压后把里面的 wb2api.exe 拷到这里。

打包时 electron-builder 会把它复制到安装目录的 resources\wb2api.exe。
开发态（npm start）直接从这里读取。

注意：程序不会、也不应该把账号凭证放在这个目录。
所有可写数据（config.json / auths / data / logs）都在 %APPDATA%\WorkBuddy Desktop\runtime。
