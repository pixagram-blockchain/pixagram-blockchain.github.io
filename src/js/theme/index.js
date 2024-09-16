import {createTheme} from "@material-ui/core/styles";

import lightPalette from "./lightPalette";
import overrides from "./overrides";
import typography from "./typography";


const lightTheme = createTheme({
    palette: lightPalette,
    overrides,
    typography
});
module.exports = {
    lightTheme: lightTheme
};