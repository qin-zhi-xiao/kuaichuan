param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference='Stop'
$before=[IO.Compression.ZipFile]::OpenRead((Resolve-Path 'chk/plat/sync-1797760813587/快传.zip'))
$after=[IO.Compression.ZipFile]::OpenRead((Resolve-Path "chk/plat/$Folder/快传.zip"))
function ReadEntry($entry) {
    $reader=[IO.StreamReader]::new($entry.Open())
    try { return $reader.ReadToEnd().Replace("`r`n","`n") } finally { $reader.Dispose() }
}
try {
    if ($before.Entries.Count -ne $after.Entries.Count) { throw 'Archive entry count changed' }
    foreach ($entry in $before.Entries) {
        if (!$entry.Name) { continue }
        $name=$entry.FullName
        $old=ReadEntry $entry
        $new=ReadEntry $after.GetEntry($name)
        $localPath=Join-Path 'src' $name
        if (!(Test-Path -LiteralPath $localPath)) {
            if ($old -cne $new) { throw "Unexpected platform file change: $name" }
            continue
        }
        $local=[IO.File]::ReadAllText((Resolve-Path $localPath)).Replace("`r`n","`n")
        if ($old -cne $new) {
            if ($local -ceq $new) { "MATCH $name" }
            else { "MISMATCH $name local=$($local.Length) remote=$($new.Length) trimmedEqual=$($local.TrimEnd() -ceq $new.TrimEnd())" }
        } elseif ($local.TrimEnd() -cne $new.TrimEnd()) { "PENDING $name" }
    }
} finally { $before.Dispose(); $after.Dispose() }
