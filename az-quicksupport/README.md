# Wydanie Windows AZ QuickSupport przez SignPath Foundation

Ten katalog przygotowuje wydanie do zgłoszenia. Status podpisu zależy od akceptacji przez fundację i zatwierdzenia żądań podpisania. Workflow buduje dwa przenośne programy i instalator MSI serwisanta. Instalator działa w profilu użytkownika i dodaje skrót w menu Start.

## Zgłoszenie do fundacji

Projekt jest rozwijany jako fork RustDesk. Fundacja oczekuje już udostępnionego wydania w formacie zgłaszanym do podpisania, opisu funkcji, aktywnego utrzymania i możliwej do sprawdzenia reputacji. Dla forka należy wskazać podpisywane wydania gałęzi upstream, z której pochodzi kod. Przed publikacją trzeba przejrzeć licencje zależności, wszystkie pliki przeznaczone do udostępnienia oraz wskazać członków zespołu odpowiedzialnych za zmiany, recenzję i akceptację podpisu. Włącz uwierzytelnianie wieloskładnikowe w repozytorium i SignPath. [Wymagania fundacji](https://signpath.org/terms)

Ścieżka wydania buduje Flutter i Rust na hostowanych maszynach GitHub. Odrzuca Scitera i pomija dodatkowe sterowniki z pakietu upstream. SignPath podpisuje dwa binaria z własnego forka. Pozostałe biblioteki Flutter i jego wtyczek pochodzą z zależności upstream. Ich licencje i zachowanie z kontrolą aplikacji wymagają sprawdzenia w gotowym wydaniu. [Integracja GitHub](https://docs.signpath.io/trusted-build-systems/github)

Na stronie każdego wydania zamieść odnośnik do sekcji [Code signing policy](../README.md#code-signing-policy). Po akceptacji dodaj w tej sekcji wymagane przez fundację przypisanie podpisu. W zgłoszeniu podaj publiczny adres forka, adres wydania, licencję AGPL-3.0 i opis wymogu zgody odbiorcy na sesję. [Formularz zgłoszenia](https://signpath.org/apply.html)

## Dane sesji

Klient i serwisant łączą się z serwerem skonfigurowanym w wydaniu. Usługa AZ QuickSupport obsługuje kod pomocy, zgodę klienta oraz identyfikatory i uprawnienia sesji. Wykorzystuje adres IP do ograniczania liczby prób. Po zgodzie klienta połączenie zdalnego pulpitu przesyła obraz ekranu i polecenia sterowania między urządzeniami, używając przekaźnika sesji.

Usługa obsługująca kody zapisuje w swoim dzienniku identyfikator sesji, czas i typ zdarzenia. Operator serwera określa zasady przechowywania tych dzienników oraz ustawienia logów serwera i przekaźnika. Polityka RustDesk dotyczy usług udostępnianych przez jego producenta. [Polityka prywatności RustDesk](https://rustdesk.com/privacy/)

## Konfiguracja podpisywania po akceptacji

1. Połącz zatwierdzony fork z zaufanym systemem kompilacji GitHub w SignPath. Ogranicz politykę do zatwierdzonej gałęzi i workflow `.github/workflows/az-quicksupport-signpath.yml`. Ustaw ręczną akceptację żądań wydania. [Uprawnienia i polityki](https://docs.signpath.io/trusted-build-systems/github)
2. Dodaj do zatwierdzonego projektu konfiguracje artefaktów `az-engine` z `signpath-engine.xml` i `az-release` z `signpath-release.xml`. Pierwsza podpisuje pliki silnika AZ QuickSupport przed osadzeniem go w programach, a druga podpisuje oba programy, program w MSI i sam MSI. Biblioteki Flutter i jego wtyczek zachowują podpis wydawcy oficjalnego wydania RustDesk. Kompilacja sprawdza SHA-256 instalatora źródłowego oraz weryfikuje podpis i znacznik czasu każdej biblioteki. [Konfiguracja artefaktów](https://docs.signpath.io/artifact-configuration/examples)
3. Zabezpiecz środowisko GitHub `signpath-release` recenzją wydania. Ustaw sekret `SIGNPATH_API_TOKEN` dla roli wysyłającej żądania i zmienne `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG` oraz `SIGNPATH_RELEASE_POLICY`. Zmienne repozytorium `AZ_SUPPORT_ORIGIN` i `AZ_SUPPORT_PUBLIC_KEY` zawierają adres HTTPS na porcie 443 oraz publiczny klucz serwera. Dane dostępowe serwisanta i prywatne klucze pozostają poza kompilacją.
4. Uruchom **AZ QuickSupport Windows** z wersją `major.minor.build`. Próba budowania używa odznaczonej opcji `sign_release`. Po zaakceptowaniu projektu uruchom podpisywanie na domyślnej gałęzi i zatwierdź oba żądania w SignPath. Zweryfikowane pliki pojawią się jako artefakt workflow `az-windows-verified-signpath`.

## Odbiór na Windows

Workflow sprawdza ważność podpisu, wydawcę SignPath Foundation, obecność znacznika czasu i metadane wersji. Odczytuje również MSI i sprawdza podpis zawartego w nim programu. Porównuje osadzony silnik w obu EXE i w programie z MSI z dokładnym archiwum użytym podczas budowania.

Na komputerze testowym sprawdź w **Zabezpieczenia Windows → Kontrola aplikacji i przeglądarki**, czy **Inteligentna kontrola aplikacji** pokazuje **Włączono**. Uruchom przenośne pliki, a następnie zainstaluj i odinstaluj MSI w profilu testowym. Wykonaj między dwoma komputerami próbę kodu, zgody, obrazu, sterowania i zakończenia po cofnięciu zgody. Jeżeli Windows zablokuje komponent, odczytaj jego nazwę w dzienniku `Microsoft-Windows-CodeIntegrity/Operational`. [Test Microsoft](https://learn.microsoft.com/en-us/windows/apps/develop/smart-app-control/test-your-app-with-smart-app-control)
