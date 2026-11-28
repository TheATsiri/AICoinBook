param(
    [ValidateSet("docker", "sqlite")]
    [string]$Mode = "docker"
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$pythonExe = (Get-Command python -ErrorAction Stop).Source
Push-Location $projectRoot
try {
    if ($Mode -eq "sqlite") {
        & $pythonExe "backup_coinbook.py" "sqlite"
        if ($LASTEXITCODE -ne 0) { throw "Η δημιουργία αντιγράφου SQLite απέτυχε." }
        return
    }

    $runningServices = & docker compose ps --status running --services
    if ($LASTEXITCODE -ne 0) { throw "Δεν ήταν δυνατός ο έλεγχος των υπηρεσιών Docker. Βεβαιώσου ότι λειτουργεί το Docker Desktop." }
    $databaseWasRunning = $runningServices -contains "db"
    $appWasRunning = $runningServices -contains "app"

    if (-not $databaseWasRunning) {
        & docker compose up -d db
        if ($LASTEXITCODE -ne 0) { throw "Δεν ήταν δυνατή η εκκίνηση της PostgreSQL." }
    }
    if ($appWasRunning) {
        & docker compose stop app
        if ($LASTEXITCODE -ne 0) { throw "Δεν ήταν δυνατή η προσωρινή παύση της εφαρμογής." }
    }

    try {
        & $pythonExe "backup_coinbook.py" "docker"
        if ($LASTEXITCODE -ne 0) { throw "Η δημιουργία αντιγράφου Docker απέτυχε." }
    }
    finally {
        if ($appWasRunning) {
            & docker compose start app
            if ($LASTEXITCODE -ne 0) { throw "Το backup ολοκληρώθηκε ή απέτυχε, αλλά η εφαρμογή δεν ξεκίνησε ξανά. Εκτέλεσε: docker compose start app" }
        }
    }
}
finally {
    Pop-Location
}
